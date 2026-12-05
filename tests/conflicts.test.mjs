import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { at, assign, caseReady, enroll, finishInput, opinion, recheck } from '../samples/workflow.mjs';
import { panel, refuseQuery, reject } from './support.mjs';

function warrantInput(packet, aliasName, overrides = {}) {
  return {
    kind: 'open-conflict-check', release: packet.release, opinion: aliasName,
    candidateSchool: 'north', inspector: 'auditor',
    reason: '该条意见提到只有一个相关机构知道的细节',
    starts: at(30), ends: at(40), ...overrides,
  };
}

function releasedPanel(t, members = [['anna', 'north'], ['bai', 'east'], ['cai', 'south']]) {
  const env = panel(t, { members });
  const a = assign(env.book, 'seat-a', env.anna, 6);
  const b = assign(env.book, 'seat-b', env.bai, 6);
  opinion(env.book, a, 7);
  opinion(env.book, b, 7);
  const packet = env.book.put('released', 'chair', 16, finishInput());
  const aliases = packet.body.opinions.map((item) => item.label);
  return { ...env, packet, aliases };
}

test('受限核对经两个独立批准后只核对一条意见与一个候选关系，证实冲突才撤限并重评', (t) => {
  const { book, packet, aliases } = releasedPanel(t);
  const annaAlias = aliases[0];
  assert.match(annaAlias, /^[a-f0-9]{24}$/);
  reject(book, 'chair', 'warrant-0', 29, warrantInput(packet, annaAlias), 'operator_scope');
  reject(book, 'intake', 'warrant-bad-alias', 29,
    warrantInput(packet, 'opinion-seat-a'), 'opinion_alias');
  reject(book, 'intake', 'warrant-bad-release', 29,
    warrantInput({ ...packet, release: 'other' }, annaAlias), 'release_missing');
  const opened = book.put('warrant-1', 'intake', 29, warrantInput(packet, annaAlias));
  assert.equal(opened.state, 'requested');
  assert.equal(opened.opinion, annaAlias);
  const blob = JSON.stringify(opened);
  for (const secret of ['anna', 'opinion-seat-a']) assert.equal(blob.includes(secret), false);
  reject(book, 'approver', 'approve-first', 30, { kind: 'approve-conflict-check', warrant: 'warrant-1', role: 'approver' },
    'warrant_approval');
  reject(book, 'east-chair', 'approve-foreign', 30,
    { kind: 'approve-conflict-check', warrant: 'warrant-1', role: 'chair' }, 'operator_scope');
  const chairOk = book.put('chair-yes', 'chair', 30,
    { kind: 'approve-conflict-check', warrant: 'warrant-1', role: 'chair' });
  assert.equal(chairOk.state, 'chair-approved');
  reject(book, 'chair', 'chair-again', 30,
    { kind: 'approve-conflict-check', warrant: 'warrant-1', role: 'chair' }, 'warrant_approval');
  reject(book, 'registrar', 'not-approver', 31,
    { kind: 'approve-conflict-check', warrant: 'warrant-1', role: 'approver' }, 'operator_scope');
  const approverOk = book.put('approver-yes', 'approver', 31,
    { kind: 'approve-conflict-check', warrant: 'warrant-1', role: 'approver' });
  assert.equal(approverOk.state, 'approved');
  reject(book, 'intake', 'not-inspector', 32,
    { kind: 'perform-conflict-check', warrant: 'warrant-1' }, 'operator_scope');
  const futureWarrant = book.put('warrant-future', 'intake', 32,
    warrantInput(packet, aliases[1], { starts: at(36), ends: at(39), reason: '另一条意见的许可' }));
  assert.equal(futureWarrant.state, 'requested');
  book.put('chair-future', 'chair', 32,
    { kind: 'approve-conflict-check', warrant: 'warrant-future', role: 'chair' });
  book.put('approver-future', 'approver', 32,
    { kind: 'approve-conflict-check', warrant: 'warrant-future', role: 'approver' });
  reject(book, 'auditor', 'early-check', 33,
    { kind: 'perform-conflict-check', warrant: 'warrant-future' }, 'warrant_window');
  const checked = book.put('check-1', 'auditor', 32,
    { kind: 'perform-conflict-check', warrant: 'warrant-1' });
  assert.equal(checked.matched, true);
  assert.equal(checked.candidateSchool, 'north');
  assert.equal(checked.opinion, annaAlias);
  assert.equal(JSON.stringify(checked).includes('anna'), false);
  reject(book, 'auditor', 'check-again', 33,
    { kind: 'perform-conflict-check', warrant: 'warrant-1' }, 'warrant_checked');
  reject(book, 'chair', 'settle-too-early', 33,
    { kind: 'perform-conflict-check', warrant: 'warrant-9' }, 'warrant_missing');
  reject(book, 'approver', 'not-chair', 34,
    { kind: 'resolve-conflict-check', warrant: 'warrant-1', note: '处置' }, 'operator_scope');
  const settled = book.put('resolve-1', 'chair', 34,
    { kind: 'resolve-conflict-check', warrant: 'warrant-1', note: '按真实核对确认机构利害冲突' });
  assert.equal(settled.outcome, 'confirmed');
  assert.equal(settled.needRereview, true);
  assert.deepEqual(settled.limited, [packet.release]);
  assert.equal(recheck(book, packet, 34).current, false);
  assert.equal(recheck(book, packet, 34).status, 'restricted');
  assert.equal(book.query('opinion-proof', { opinion: 'opinion-seat-a' }, 34).state, 'disputed');
  assert.equal(book.query('opinion-proof', { opinion: 'opinion-seat-b' }, 34).state, 'accepted');
  const outcome = book.query('conflict-outcomes', { case: 'case-a' }, 34, 'intake');
  assert.equal(outcome.outcomes[0].resolution.needRereview, true);
  assert.equal(JSON.stringify(outcome).includes('anna'), false);
  assert.equal(JSON.stringify(outcome).includes('north'), false);
  const full = book.query('conflict-warrant', { warrant: 'warrant-1' }, 34);
  assert.equal(full.check.matched, true);
  assert.equal(full.state, 'settled');
  assert.equal(book.audit().consistent, true);
});

test('核对证伪时不撤限原意见，参与者仅看到无需重新评阅的异议结论', (t) => {
  const env = panel(t, { members: [['anna', 'north'], ['bai', 'east'], ['cai', 'south']] });
  const a = assign(env.book, 'seat-a', env.anna, 6);
  const b = assign(env.book, 'seat-b', env.bai, 6);
  opinion(env.book, a, 7);
  opinion(env.book, b, 7);
  const packet = env.book.put('released', 'chair', 16, finishInput());
  const baiAlias = packet.body.opinions[1].label;
  env.book.put('warrant-clear', 'intake', 29, warrantInput(packet, baiAlias, { candidateSchool: 'north' }));
  env.book.put('chair-clear', 'chair', 30,
    { kind: 'approve-conflict-check', warrant: 'warrant-clear', role: 'chair' });
  env.book.put('approver-clear', 'approver', 31,
    { kind: 'approve-conflict-check', warrant: 'warrant-clear', role: 'approver' });
  const checked = env.book.put('check-clear', 'auditor', 32,
    { kind: 'perform-conflict-check', warrant: 'warrant-clear' });
  assert.equal(checked.matched, false);
  const settled = env.book.put('resolve-clear', 'chair', 33,
    { kind: 'resolve-conflict-check', warrant: 'warrant-clear', note: '候选关系不成立，维持原结论' });
  assert.equal(settled.outcome, 'cleared');
  assert.equal(settled.needRereview, false);
  assert.deepEqual(settled.limited, []);
  assert.equal(recheck(env.book, packet, 33).current, true);
  assert.equal(env.book.query('opinion-proof', { opinion: 'opinion-seat-b' }, 33).state, 'accepted');
  const outcome = env.book.query('conflict-outcomes', { case: 'case-a' }, 33, 'intake');
  assert.deepEqual(outcome.outcomes[0].resolution, { outcome: 'cleared', needRereview: false });
  reject(env.book, 'chair', 'resolve-once-more', 34,
    { kind: 'resolve-conflict-check', warrant: 'warrant-clear', note: '再办' }, 'warrant_settled');
  assert.equal(env.book.audit().consistent, true);
});

test('过期、未获批或指向其他意见的尝试都不能形成正式裁定，许可可重新申请', (t) => {
  const { book, packet, aliases } = releasedPanel(t);
  const target = aliases[0];
  book.put('warrant-expired', 'intake', 20, {
    ...warrantInput(packet, target), starts: at(20), ends: at(22),
  });
  book.put('chair-expired', 'chair', 20,
    { kind: 'approve-conflict-check', warrant: 'warrant-expired', role: 'chair' });
  reject(book, 'approver', 'late-approve', 23,
    { kind: 'approve-conflict-check', warrant: 'warrant-expired', role: 'approver' }, 'warrant_window');
  reject(book, 'auditor', 'expired-check', 23,
    { kind: 'perform-conflict-check', warrant: 'warrant-expired' }, 'warrant_approval');
  assert.equal(book.query('conflict-warrant', { warrant: 'warrant-expired' }, 23).state, 'expired');
  reject(book, 'chair', 'no-such-check', 24,
    { kind: 'resolve-conflict-check', warrant: 'warrant-expired', note: '无核对' }, 'warrant_check');
  book.put('warrant-fresh', 'intake', 24, warrantInput(packet, target, { starts: at(25), ends: at(29) }));
  reject(book, 'auditor', 'unchecked', 26,
    { kind: 'perform-conflict-check', warrant: 'warrant-fresh' }, 'warrant_approval');
  reject(book, 'auditor', 'foreign-warrant', 26,
    { kind: 'perform-conflict-check', warrant: 'warrant-expired' }, 'warrant_approval');
  reject(book, 'intake', 'duplicate-warrant', 24,
    warrantInput(packet, target, { starts: at(25), ends: at(28) }), 'warrant_pending');
  book.put('chair-fresh', 'chair', 25,
    { kind: 'approve-conflict-check', warrant: 'warrant-fresh', role: 'chair' });
  reject(book, 'chair', 'same-person', 26,
    { kind: 'approve-conflict-check', warrant: 'warrant-fresh', role: 'approver' }, 'operator_scope');
  assert.equal(book.audit().consistent, true);
});

test('许可只锁定一条意见，指定核查员不能借同一评阅人翻看其他项目', (t) => {
  const env = panel(t, { members: [
    ['anna', 'north'], ['bai', 'east'], ['cai', 'south'], ['dan', 'west'],
  ] });
  caseReady(env.book, 'case-b', 5, undefined, { participant: 'participant-b' });
  const a = assign(env.book, 'seat-a', env.anna, 6);
  const b = assign(env.book, 'seat-b', env.bai, 6);
  opinion(env.book, a, 7);
  opinion(env.book, b, 7);
  const packetA = env.book.put('release-a', 'chair', 16, finishInput());
  const otherA = assign(env.book, 'seat-other-a', env.anna, 17, 'case-b');
  const otherB = assign(env.book, 'seat-other-b', env.bai, 17, 'case-b');
  opinion(env.book, otherA, 18);
  opinion(env.book, otherB, 18);
  const packetB = env.book.put('release-b', 'chair', 19, finishInput('case-b'));
  const aliasA = packetA.body.opinions[0].label;
  const aliasB = packetB.body.opinions[0].label;
  env.book.put('warrant-a', 'intake', 29, warrantInput(packetA, aliasA));
  env.book.put('chair-a', 'chair', 30,
    { kind: 'approve-conflict-check', warrant: 'warrant-a', role: 'chair' });
  env.book.put('approver-a', 'approver', 31,
    { kind: 'approve-conflict-check', warrant: 'warrant-a', role: 'approver' });
  const checked = env.book.put('check-a', 'auditor', 32,
    { kind: 'perform-conflict-check', warrant: 'warrant-a' });
  assert.equal(checked.matched, true);
  const settled = env.book.put('resolve-a', 'chair', 33,
    { kind: 'resolve-conflict-check', warrant: 'warrant-a', note: 'case-a 冲突成立' });
  assert.deepEqual(settled.limited, [packetA.release]);
  assert.equal(recheck(env.book, packetA, 33).status, 'restricted');
  assert.equal(recheck(env.book, packetB, 33).current, true);
  assert.equal(env.book.query('opinion-proof', { opinion: 'opinion-seat-other-a' }, 33).state, 'accepted');
  assert.equal(aliasA !== aliasB, true);
  reject(env.book, 'auditor', 'reuse-on-case-b', 34,
    { kind: 'perform-conflict-check', warrant: 'warrant-a' }, 'warrant_checked');
  assert.equal(env.book.audit().consistent, true);
});

test('平常查询不会向参与者或外校拼出获准核对的身份', (t) => {
  const { book, packet, aliases } = releasedPanel(t);
  book.put('warrant-1', 'intake', 29, warrantInput(packet, aliases[0]));
  book.put('chair-1', 'chair', 30,
    { kind: 'approve-conflict-check', warrant: 'warrant-1', role: 'chair' });
  book.put('approver-1', 'approver', 31,
    { kind: 'approve-conflict-check', warrant: 'warrant-1', role: 'approver' });
  book.put('check-1', 'auditor', 32, { kind: 'perform-conflict-check', warrant: 'warrant-1' });
  refuseQuery(book, 'conflict-warrant', 'intake', 33, { warrant: 'warrant-1' }, 'operator_scope');
  refuseQuery(book, 'conflict-warrant', 'east-chair', 33, { warrant: 'warrant-1' }, 'operator_scope');
  const chairView = book.query('conflict-warrant', { warrant: 'warrant-1' }, 33, 'chair');
  assert.equal(chairView.candidateSchool, null);
  assert.equal(chairView.inspector, 'auditor');
  const auditorView = book.query('conflict-warrant', { warrant: 'warrant-1' }, 33);
  assert.equal(auditorView.candidateSchool, 'north');
  const participant = book.query('conflict-outcomes', { case: 'case-a' }, 33, 'intake');
  const text = JSON.stringify(participant);
  for (const secret of ['anna', 'north', 'opinion-seat-a']) assert.equal(text.includes(secret), false);
  refuseQuery(book, 'conflict-outcomes', 'another-intake', 33, { case: 'case-a' }, 'operator_scope');
});

test('冲突撤限后可补评并以独立依据出具更正，未采用冲突意见的业务继续有效', (t) => {
  const env = panel(t, { members: [
    ['anna', 'north'], ['bai', 'east'], ['cai', 'south'], ['dan', 'west'],
  ] });
  caseReady(env.book, 'case-b', 5, undefined, { participant: 'participant-b' });
  const a = assign(env.book, 'seat-a', env.anna, 6);
  const b = assign(env.book, 'seat-b', env.bai, 6);
  opinion(env.book, a, 7);
  opinion(env.book, b, 7);
  const first = env.book.put('release-a', 'chair', 16, finishInput());
  const otherA = assign(env.book, 'seat-other-a', env.anna, 17, 'case-b');
  const otherB = assign(env.book, 'seat-other-b', env.bai, 17, 'case-b');
  opinion(env.book, otherA, 18);
  opinion(env.book, otherB, 18);
  const otherRelease = env.book.put('release-b', 'chair', 19, finishInput('case-b'));
  const aliasA = first.body.opinions[0].label;
  env.book.put('warrant-a', 'intake', 29, warrantInput(first, aliasA));
  env.book.put('chair-a', 'chair', 30,
    { kind: 'approve-conflict-check', warrant: 'warrant-a', role: 'chair' });
  env.book.put('approver-a', 'approver', 31,
    { kind: 'approve-conflict-check', warrant: 'warrant-a', role: 'approver' });
  env.book.put('check-a', 'auditor', 32, { kind: 'perform-conflict-check', warrant: 'warrant-a' });
  env.book.put('resolve-a', 'chair', 33,
    { kind: 'resolve-conflict-check', warrant: 'warrant-a', note: '冲突成立，撤限并补评' });
  reject(env.book, 'chair', 'too-few', 34, finishInput('case-a', first.release), 'review_quorum');
  const replacement = assign(env.book, 'seat-c', env.cai, 34);
  opinion(env.book, replacement, 35);
  const corrected = env.book.put('corrected', 'chair', 36, finishInput('case-a', first.release));
  assert.equal(recheck(env.book, first, 36).status, 'superseded');
  assert.equal(recheck(env.book, corrected, 36).current, true);
  assert.equal(corrected.body.predecessor, first.release);
  assert.equal(recheck(env.book, otherRelease, 36).current, true);
  assert.equal(env.book.audit().consistent, true);
});

test('直接篡改核对结果或实际访问范围会被审计识别，过期许可办结后可重新申请', (t) => {
  const { book, path, packet, aliases } = releasedPanel(t);
  book.put('warrant-1', 'intake', 29, warrantInput(packet, aliases[0]));
  book.put('chair-1', 'chair', 30,
    { kind: 'approve-conflict-check', warrant: 'warrant-1', role: 'chair' });
  book.put('approver-1', 'approver', 31,
    { kind: 'approve-conflict-check', warrant: 'warrant-1', role: 'approver' });
  const checked = book.put('check-1', 'auditor', 32,
    { kind: 'perform-conflict-check', warrant: 'warrant-1' });
  assert.match(checked.scopeDigest, /^[a-f0-9]{64}$/);
  assert.deepEqual(checked.accessedScope, {
    warrant: 'warrant-1', release: packet.release, opinion: aliases[0], candidateSchool: 'north',
  });
  const raw = new DatabaseSync(path);
  t.after(() => raw.close());
  raw.prepare('UPDATE conflict_check SET matched=0 WHERE warrant_id=?').run('warrant-1');
  const tampered = book.call(['audit', 'auditor']);
  assert.equal(tampered.answer.code, 'conflict_check_integrity');
  raw.prepare('UPDATE conflict_check SET matched=1 WHERE warrant_id=?').run('warrant-1');
  raw.prepare('UPDATE conflict_check SET scope_digest=? WHERE warrant_id=?').run('0'.repeat(64), 'warrant-1');
  const scopeBroken = book.call(['audit', 'auditor']);
  assert.equal(scopeBroken.answer.code, 'conflict_check_integrity');
  raw.prepare('UPDATE conflict_check SET scope_digest=? WHERE warrant_id=?').run(checked.scopeDigest, 'warrant-1');
  assert.equal(book.audit().consistent, true);
});

test('过期未核对的许可办结后，同一疑点可以重新申请并完成有限核对', (t) => {
  const { book, packet, aliases } = releasedPanel(t);
  book.put('warrant-old', 'intake', 20, {
    ...warrantInput(packet, aliases[0]), starts: at(20), ends: at(22),
  });
  book.put('chair-old', 'chair', 20,
    { kind: 'approve-conflict-check', warrant: 'warrant-old', role: 'chair' });
  book.put('approver-old', 'approver', 21,
    { kind: 'approve-conflict-check', warrant: 'warrant-old', role: 'approver' });
  assert.equal(book.query('conflict-warrant', { warrant: 'warrant-old' }, 23).state, 'expired');
  reject(book, 'auditor', 'late', 23,
    { kind: 'perform-conflict-check', warrant: 'warrant-old' }, 'warrant_window');
  book.put('warrant-new', 'intake', 24, warrantInput(packet, aliases[0], { starts: at(25), ends: at(30) }));
  book.put('chair-new', 'chair', 25,
    { kind: 'approve-conflict-check', warrant: 'warrant-new', role: 'chair' });
  book.put('approver-new', 'approver', 26,
    { kind: 'approve-conflict-check', warrant: 'warrant-new', role: 'approver' });
  const checked = book.put('check-new', 'auditor', 27,
    { kind: 'perform-conflict-check', warrant: 'warrant-new' });
  assert.equal(checked.matched, true);
  const settled = book.put('resolve-new', 'chair', 28,
    { kind: 'resolve-conflict-check', warrant: 'warrant-new', note: '重新申请后的核对成立' });
  assert.equal(settled.outcome, 'confirmed');
  assert.equal(book.audit().consistent, true);
});
