import { active, code, digest, enumValue, iso, need, pageInput, shape, utc, words } from '../storage/shape.mjs';
import { alias } from '../storage/signatures.mjs';
import { packed } from '../storage/store.mjs';

const day = 86_400_000;
const maxWindow = 30 * day;

function warrantOf(s, id) {
  const identifier = code(id);
  const row = s.get('SELECT * FROM conflict_warrant WHERE id=?', identifier);
  need(row, 'warrant_missing', '没有这项受限核对许可');
  return row;
}

function opinionByAlias(s, release, aliasName) {
  const rows = s.all(`SELECT o.* FROM endorsement e JOIN opinion o ON o.id=e.opinion_id
    WHERE e.release_id=? ORDER BY o.id`, release.id);
  return rows.find((row) => opinionAlias(s, row) === aliasName);
}

function opinionAlias(s, row) {
  const file = s.file(row.case_id);
  const round = s.round(file.round_id);
  return alias(s.desk().alias_key, 'opinion', round.id, file.id, row.id);
}

function warrantState(s, row, now) {
  if (s.get('SELECT 1 FROM conflict_resolution WHERE warrant_id=?', row.id)) return 'settled';
  if (s.get('SELECT 1 FROM conflict_check WHERE warrant_id=?', row.id)) return 'checked';
  if (now >= row.ends) return 'expired';
  if (row.independent_approver !== null) return 'approved';
  if (row.chair_approver !== null) return 'chair-approved';
  return 'requested';
}

function openWarrant(s, opinionId, now) {
  const rows = s.all('SELECT * FROM conflict_warrant WHERE opinion_id=? ORDER BY created_at,id', code(opinionId));
  return rows.find((row) => ['requested', 'chair-approved', 'approved', 'checked'].includes(warrantState(s, row, now))) ?? null;
}

export function openConflictCheck(s, raw, ctx) {
  shape(raw, ['kind', 'release', 'opinion', 'candidateSchool', 'inspector', 'reason', 'starts', 'ends']);
  const release = s.get('SELECT * FROM release WHERE id=?', code(raw.release));
  need(release, 'release_missing', '请求须指向原匿名结论');
  const file = s.file(release.case_id);
  const round = s.round(file.round_id);
  s.operator(ctx.actor, ['intake'], round.school_id);
  need(file.representative === ctx.actor, 'operator_scope', '只有原材料经办人可代为提出疑点核对');
  const inspector = s.operator(raw.inspector, ['auditor']);
  const candidate = s.school(code(raw.candidateSchool));
  need(candidate.id !== round.school_id, 'candidate_scope', '候选关系须是与该项目有关的外部机构');
  need(/^[a-f0-9]{24}$/.test(raw.opinion), 'opinion_alias', '意见须用结论中的盲名指认，不能直接报内部标识');
  const endorsed = opinionByAlias(s, release, raw.opinion);
  need(endorsed && endorsed.case_id === file.id, 'opinion_missing', '该条意见不属于所指的匿名结论');
  const starts = utc(raw.starts);
  const ends = utc(raw.ends);
  need(ctx.now <= starts && starts < ends && ends - starts <= maxWindow && ends - starts >= 60_000,
    'warrant_window', '核对期限须是不超过 30 天的有限窗口');
  const current = openWarrant(s, endorsed.id, ctx.now);
  need(current === null, 'warrant_pending', '该条意见已有一项尚未办结的受限核对许可');
  const row = {
    id: ctx.id, release_id: release.id, opinion_id: endorsed.id, case_id: file.id,
    opinion_alias: opinionAlias(s, endorsed), candidate_school: candidate.id,
    inspector: inspector.id, representative: ctx.actor, reason: words(raw.reason, 600),
    starts, ends, created_at: ctx.now,
  };
  s.run(`INSERT INTO conflict_warrant (id,release_id,opinion_id,case_id,opinion_alias,candidate_school,
    inspector,representative,reason,starts,ends,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  row.id, row.release_id, row.opinion_id, row.case_id, row.opinion_alias, row.candidate_school,
  row.inspector, row.representative, row.reason, row.starts, row.ends, row.created_at);
  return { warrant: row.id, release: release.id, opinion: row.opinion_alias, candidateSchool: row.candidate_school,
    inspector: row.inspector, starts: iso(starts), ends: iso(ends), state: 'requested' };
}

export function approveConflictCheck(s, raw, ctx) {
  shape(raw, ['kind', 'warrant', 'role']);
  const row = warrantOf(s, raw.warrant);
  const who = s.operator(ctx.actor, ['chair', 'approver']);
  const part = enumValue(raw.role, ['chair', 'approver']);
  need(ctx.now < row.ends, 'warrant_window', '核对期限已过，不能再批准这项许可');
  if (part === 'chair') {
    const round = s.round(s.file(row.case_id).round_id);
    need(who.role === 'chair' && who.school_id === round.school_id, 'operator_scope', '项目负责人只能由本校评阅负责人担任');
    need(row.chair_approver === null, 'warrant_approval', '负责人已经批准过这项许可');
    s.run('UPDATE conflict_warrant SET chair_approver=?,chair_at=? WHERE id=?', ctx.actor, ctx.now, row.id);
  } else {
    need(who.role === 'approver', 'operator_scope', '独立批准须由全局验收经办人办理');
    need(row.chair_approver !== null, 'warrant_approval', '须先取得项目负责人的批准');
    need(ctx.actor !== row.chair_approver, 'warrant_independence', '两项批准须由相互独立的经办人作出');
    need(row.independent_approver === null, 'warrant_approval', '独立经办人已经批准过这项许可');
    s.run('UPDATE conflict_warrant SET independent_approver=?,approver_at=? WHERE id=?', ctx.actor, ctx.now, row.id);
  }
  return { warrant: row.id, role: part, approvedBy: ctx.actor, at: iso(ctx.now),
    state: part === 'chair' ? 'chair-approved' : 'approved' };
}

export function performConflictCheck(s, raw, ctx) {
  shape(raw, ['kind', 'warrant']);
  const row = warrantOf(s, raw.warrant);
  need(row.inspector === ctx.actor, 'operator_scope', '只有许可指定的核查员可以办理这次有限核对');
  s.operator(ctx.actor, ['auditor']);
  need(row.chair_approver !== null && row.independent_approver !== null,
    'warrant_approval', '未经两个独立经办人批准，不能实施核对');
  need(active(row.starts, row.ends, ctx.now), 'warrant_window', '核对只能在许可的有限期限内办理');
  const existing = s.get('SELECT * FROM conflict_check WHERE warrant_id=?', row.id);
  need(existing === undefined, 'warrant_checked', '这项许可的实际核对已经作出，不能翻看或重办');
  const opinion = s.get('SELECT * FROM opinion WHERE id=?', row.opinion_id);
  need(opinion.id === row.opinion_id && opinion.case_id === row.case_id &&
    opinionAlias(s, opinion) === row.opinion_alias, 'warrant_scope', '许可锁定的意见或盲名已不一致');
  const matched = opinion.school_id === row.candidate_school ? 1 : 0;
  const scope = { warrant: row.id, release: row.release_id, opinion: row.opinion_alias,
    candidateSchool: row.candidate_school };
  const scopeDigest = digest(scope);
  s.run(`INSERT INTO conflict_check (warrant_id,opinion_id,candidate_school,inspector,matched,scope_digest,
    request,checked_at) VALUES (?,?,?,?,?,?,?,?)`,
  row.id, row.opinion_id, row.candidate_school, row.inspector, matched, scopeDigest, ctx.id, ctx.now);
  return { warrant: row.id, release: row.release_id, opinion: row.opinion_alias,
    candidateSchool: row.candidate_school, matched: matched === 1, checkedAt: iso(ctx.now),
    accessedScope: scope, scopeDigest, state: 'checked' };
}

export function resolveConflictCheck(s, raw, ctx) {
  shape(raw, ['kind', 'warrant', 'note']);
  const row = warrantOf(s, raw.warrant);
  const file = s.file(row.case_id);
  const round = s.round(file.round_id);
  s.operator(ctx.actor, ['chair'], round.school_id);
  const check = s.get('SELECT * FROM conflict_check WHERE warrant_id=?', row.id);
  need(check, 'warrant_check', '没有实际核对记录，不能作出正式裁定');
  need(s.get('SELECT 1 FROM conflict_resolution WHERE warrant_id=?', row.id) === undefined,
    'warrant_settled', '这项核对已经办结');
  const note = words(raw.note, 600);
  const confirmed = check.matched === 1;
  const limited = [];
  if (confirmed) {
    s.run(`UPDATE opinion SET disputed_at=?,dispute_reason=? WHERE id=? AND disputed_at IS NULL`,
      ctx.now, '受限核对证实该意见来自与项目存在利害关系的机构', row.opinion_id);
    const releases = s.all(`SELECT DISTINCT e.release_id AS id FROM endorsement e
      JOIN opinion o ON o.id=e.opinion_id JOIN release r ON r.id=e.release_id
      WHERE o.id=? AND r.restricted_at IS NULL AND r.superseded_at IS NULL ORDER BY e.release_id`, row.opinion_id);
    for (const item of releases) {
      const result = s.run(`UPDATE release SET restricted_at=?,restriction=?
        WHERE id=? AND restricted_at IS NULL AND superseded_at IS NULL`,
      ctx.now, '受限核对证实采用意见存在机构利害冲突', item.id);
      if (result.changes) limited.push(item.id);
    }
  }
  s.run('INSERT INTO conflict_resolution (warrant_id,outcome,need_rereview,limited,chair,request,note,resolved_at) VALUES (?,?,?,?,?,?,?,?)',
    row.id, confirmed ? 'confirmed' : 'cleared', confirmed ? 1 : 0, packed(limited), ctx.actor, ctx.id, note, ctx.now);
  return { warrant: row.id, release: row.release_id, opinion: row.opinion_alias,
    outcome: confirmed ? 'confirmed' : 'cleared', needRereview: confirmed,
    limited, state: 'settled', note };
}

function warrantView(s, row, ctx, now) {
  const who = s.operator(ctx.actor, ['auditor', 'chair', 'approver']);
  if (who.role === 'chair') {
    const round = s.round(s.file(row.case_id).round_id);
    need(who.school_id === round.school_id, 'operator_scope', '没有此项目的核对权限');
  }
  const state = warrantState(s, row, now);
  const check = s.get('SELECT matched,scope_digest,checked_at FROM conflict_check WHERE warrant_id=?', row.id);
  const settled = s.get('SELECT outcome,need_rereview FROM conflict_resolution WHERE warrant_id=?', row.id);
  return {
    warrant: row.id, release: row.release_id, opinion: row.opinion_alias,
    candidateSchool: candidateSchoolVisible(who, row), inspector: row.inspector,
    reason: row.reason, starts: iso(row.starts), ends: iso(row.ends), state,
    chairApproval: row.chair_approver === null ? null : { by: row.chair_approver, at: iso(row.chair_at) },
    independentApproval: row.independent_approver === null ? null
      : { by: row.independent_approver, at: iso(row.approver_at) },
    check: check === undefined ? null : { matched: check.matched === 1,
      scopeDigest: who.role === 'auditor' ? check.scope_digest : null, at: iso(check.checked_at) },
    resolution: settled === undefined ? null
      : { outcome: settled.outcome, needRereview: settled.need_rereview === 1 },
  };
}

function candidateSchoolVisible(who, row) {
  return who.role === 'auditor' ? row.candidate_school : null;
}

export function conflictWarrantView(s, raw, ctx) {
  shape(raw, ['warrant']);
  return warrantView(s, warrantOf(s, raw.warrant), ctx, ctx.now);
}

export function conflictOutcomeView(s, raw, ctx) {
  shape(raw, ['case'], ['after', 'limit']);
  const file = s.file(code(raw.case));
  const round = s.round(file.round_id);
  const who = s.operator(ctx.actor, ['intake', 'auditor']);
  need(who.role === 'auditor' || (who.school_id === round.school_id && file.representative === ctx.actor),
    'operator_scope', '只有原经办人可以查看其项目的异议结论');
  const { after, limit } = pageInput(raw);
  const rows = s.all(`SELECT * FROM conflict_warrant WHERE case_id=? AND id>? ORDER BY id LIMIT ?`,
    file.id, after ?? '', limit + 1);
  const items = rows.slice(0, limit).map((row) => {
    const state = warrantState(s, row, ctx.now);
    const settled = s.get('SELECT outcome,need_rereview FROM conflict_resolution WHERE warrant_id=?', row.id);
    return {
      warrant: row.id, release: row.release_id, opinion: row.opinion_alias, state,
      resolution: settled === undefined ? null
        : { outcome: settled.outcome, needRereview: settled.need_rereview === 1 },
    };
  });
  return { case: file.id, label: file.label, outcomes: items,
    next: rows.length > limit ? rows[limit - 1].id : null };
}
