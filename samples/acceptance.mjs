import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assign, at, caseReady, desk, enroll, establish, finishInput, opinion, recheck, roundInput } from './workflow.mjs';

const path = mkdtempSync(join(tmpdir(), 'blind-review-'));
try {
  const book = desk(join(path, 'desk.sqlite'));
  book.put('initialize', 'registrar', 0, establish());
  const first = enroll(book, 'first', 'north');
  const second = enroll(book, 'second', 'east');
  const replacement = enroll(book, 'replacement', 'south');
  book.put('review', 'chair', 2, roundInput());
  caseReady(book);
  const a = assign(book, 'seat-a', first, 6);
  const b = assign(book, 'seat-b', second, 6);
  opinion(book, a, 7);
  opinion(book, b, 7);
  const released = book.put('released', 'chair', 16, finishInput());
  assert.equal(released.body.tally.ready, 2);
  assert.equal(recheck(book, released, 16).current, true);
  book.put('received', 'intake', 17, { kind: 'accept-release', release: released.release, seal: released.seal, purpose: 'teaching' });
  const anchored = book.audit();
  const stopped = book.put('stopped', 'approver', 18, {
    kind: 'close-credential', credential: first.credential, mode: 'suspect', reason: '原评阅材料的身份归属待复核',
  });
  assert.deepEqual(stopped.limited, [released.release]);
  assert.equal(recheck(book, released, 18).authentic, true);
  const inbox = book.query('receipt-inbox', { round: 'review' }, 18, 'intake');
  assert.equal(inbox.receipts[0].needsAction, true);
  const c = assign(book, 'seat-c', replacement, 19);
  opinion(book, c, 20);
  const corrected = book.put('corrected', 'chair', 21, finishInput('case-a', released.release));
  book.put('accept-correction', 'intake', 22, {
    kind: 'accept-release', release: corrected.release, seal: corrected.seal, purpose: 'teaching',
  });
  const followup = book.put('respond', 'intake', 23, {
    kind: 'respond-to-restriction', receipt: 'received', resolution: 'replaced', successor: corrected.release, note: '已替换课堂工作材料',
  });
  const audit = book.audit({ sequence: anchored.sequence, hash: anchored.hash });
  assert.equal(recheck(book, released, 23).status, 'superseded');
  assert.equal(recheck(book, corrected, 23).current, true);
  assert.equal(audit.consistent, true);
  const challengedAlias = released.body.opinions[0].label;
  const warrant = book.put('conflict-warrant', 'intake', 24, {
    kind: 'open-conflict-check', release: released.release, opinion: challengedAlias,
    candidateSchool: 'north', inspector: 'auditor',
    reason: '该意见含只有一个相关机构知道的情况，申请有限核对这一条意见与该候选关系',
    starts: at(25), ends: at(35),
  });
  assert.equal(warrant.state, 'requested');
  book.put('conflict-chair', 'chair', 25,
    { kind: 'approve-conflict-check', warrant: warrant.warrant, role: 'chair' });
  book.put('conflict-approver', 'approver', 26,
    { kind: 'approve-conflict-check', warrant: warrant.warrant, role: 'approver' });
  const limitedCheck = book.put('conflict-check', 'auditor', 27,
    { kind: 'perform-conflict-check', warrant: warrant.warrant });
  assert.equal(limitedCheck.matched, true);
  assert.equal(JSON.stringify(limitedCheck).includes('first'), false);
  const disposition = book.put('conflict-resolve', 'chair', 28,
    { kind: 'resolve-conflict-check', warrant: warrant.warrant, note: '真实核对证实冲突，按受限结论重新处置该意见' });
  assert.equal(disposition.outcome, 'confirmed');
  assert.equal(disposition.needRereview, true);
  const participantView = book.query('conflict-outcomes', { case: 'case-a' }, 28, 'intake');
  assert.equal(participantView.outcomes[0].resolution.needRereview, true);
  assert.equal(JSON.stringify(participantView).includes('north'), false);
  const finalAudit = book.audit();
  assert.equal(finalAudit.consistent, true);
  console.log(JSON.stringify({ initialOpinions: released.body.tally.ready, limited: stopped.limited.length,
    correctedOpinions: corrected.body.tally.ready, response: followup.resolution,
    conflict: disposition.outcome, journal: finalAudit.sequence }));
} finally {
  rmSync(path, { force: true, recursive: true });
}
