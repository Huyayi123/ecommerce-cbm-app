import assert from 'node:assert/strict';
import { reviewIssue } from '../src/utils/reviewIssue.ts';
for (const [cartons,quantity,cbm,pending,invalid] of [
  [3,60,0.3,false,false], [3,0,0.3,false,true], [0,60,0.3,false,true],
  [0,0,0.3,false,true], [0,0,0,false,false], [3,0,0,true,false],
  [1,3,0,false,false], [1,3,-1,false,true],
]) {
  assert.equal(Boolean(reviewIssue({cartons,quantity,cbm},pending)),invalid);
}
console.log('Review checks passed');
