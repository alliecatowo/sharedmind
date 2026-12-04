import {expect,it} from 'vitest';
import {containsRestrictedMessage,messageReviewReasons} from '../../../../shared/message-review';

it.each([
  ['My brother has type 1 diabetes.','health'],
  ['I earn about $60,000 a year.','financial'],
  ['We meet at 24 Willow Rd.','location'],
])('explains a potential disclosure without blocking the owner’s wording', (text,category)=>{
  expect(containsRestrictedMessage(text)).toBe(false);
  expect(messageReviewReasons(text).join(' ')).toContain(category);
});

it('distinguishes an ordinary mention of a security project from a credential assignment',()=>{
  expect(containsRestrictedMessage('Can you review the password reset guide?')).toBe(false);
  expect(containsRestrictedMessage('PIN: 1234')).toBe(true);
  expect(messageReviewReasons('The club meets at three.')).toEqual([]);
});
