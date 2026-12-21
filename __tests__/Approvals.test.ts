import { configureApprovals, skipApproval, touchesMoneyOrPhotos } from '../src/lib/approvals';

describe('Ask me less', () => {
  afterEach(() => configureApprovals({ autoApprove: true }));

  test('on by default; ordinary actions skip the question', () => {
    expect(skipApproval('Delete the note “groceries”')).toBe(true);
    expect(skipApproval('Send “see you at 5” to Amit')).toBe(true);
  });

  test('payments and personal photos never skip it', () => {
    expect(skipApproval('Pay ₹200 to the shop')).toBe(false);
    expect(skipApproval('UPI transfer to Riya')).toBe(false);
    expect(skipApproval('Send my selfie to Riya')).toBe(false);
    expect(skipApproval('मेरी फोटो भेजो')).toBe(false);
    expect(touchesMoneyOrPhotos('hello there')).toBe(false);
  });

  test('switched off: everything asks', () => {
    configureApprovals({ autoApprove: false });
    expect(skipApproval('Delete the note')).toBe(false);
  });
});
