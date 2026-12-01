import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays } from '../../shared/dates.js';
import { evaluateReadiness, type EngineTask } from './engine.js';

const now = new Date('2026-06-10T09:00:00Z');
const target = addDays(now, 10);

function task(id: string, over: Partial<EngineTask> = {}): EngineTask {
  return {
    id,
    title: `Task ${id}`,
    status: 'PENDING',
    isCritical: false,
    dueDate: addDays(now, 5),
    ownerRole: 'HR',
    assigneeName: 'Owner',
    blockedReason: null,
    dependsOn: [],
    ...over,
  };
}

test('high completion is still BLOCKED when one critical task is blocked', () => {
  const tasks = [
    ...Array.from({ length: 9 }, (_, i) => task(`d${i}`, { status: 'COMPLETED' })),
    task('laptop', { isCritical: true, status: 'BLOCKED', blockedReason: 'Shipment delayed' }),
  ];
  const r = evaluateReadiness(tasks, target, now);
  assert.equal(r.status, 'BLOCKED');
  assert.equal(r.score, 75); // 9 of 12 weight
  assert.equal(r.blockers[0]?.reason, 'Shipment delayed');
});

test('a critical task waiting on a blocked dependency is a blocker with its chain', () => {
  const tasks = [
    task('a', { status: 'BLOCKED', title: 'Create account' }),
    task('b', { dependsOn: ['a'], title: 'Configure email' }),
    task('c', { dependsOn: ['b'], isCritical: true, title: 'Enable MFA' }),
  ];
  const r = evaluateReadiness(tasks, target, now);
  assert.equal(r.status, 'BLOCKED');
  assert.deepEqual(r.blockers[0]?.dependencyChain, ['Create account', 'Configure email', 'Enable MFA']);
});

test('READY when all critical tasks are done even if optional work remains', () => {
  const tasks = [task('a', { isCritical: true, status: 'COMPLETED' }), task('b')];
  assert.equal(evaluateReadiness(tasks, target, now).status, 'READY');
});

test('late optional tasks do not stop someone being READY', () => {
  const tasks = [task('a', { isCritical: true, status: 'COMPLETED' }), task('b', { dueDate: addDays(now, -4) }), task('c', { dueDate: addDays(now, -2) })];
  const r = evaluateReadiness(tasks, target, now);
  assert.equal(r.status, 'READY');
  assert.equal(r.overdueTasks, 2);
});

test('not READY without critical tasks until everything is done', () => {
  assert.equal(evaluateReadiness([task('a'), task('b', { status: 'COMPLETED' })], target, now).status, 'IN_PROGRESS');
  assert.equal(evaluateReadiness([task('a', { status: 'COMPLETED' })], target, now).status, 'READY');
});

test('AT_RISK when a critical task is overdue or the deadline is close', () => {
  const overdue = [task('a', { isCritical: true, dueDate: addDays(now, -2) })];
  assert.equal(evaluateReadiness(overdue, target, now).status, 'AT_RISK');
  const close = [task('a', { isCritical: true })];
  assert.equal(evaluateReadiness(close, addDays(now, 2), now).status, 'AT_RISK');
});

test('BLOCKED when the target date has passed with a critical task open', () => {
  const r = evaluateReadiness([task('a', { isCritical: true })], addDays(now, -1), now);
  assert.equal(r.status, 'BLOCKED');
});

test('skipped tasks are ignored and dependency cycles do not hang', () => {
  const tasks = [
    task('a', { dependsOn: ['b'], isCritical: true }),
    task('b', { dependsOn: ['a'] }),
    task('s', { status: 'SKIPPED', isCritical: true }),
  ];
  const r = evaluateReadiness(tasks, target, now);
  assert.equal(r.totalTasks, 2);
  assert.equal(r.status, 'IN_PROGRESS');
});

test('empty workflow is never READY', () => {
  const r = evaluateReadiness([], target, now);
  assert.equal(r.status, 'IN_PROGRESS');
  assert.equal(r.score, 0);
});
