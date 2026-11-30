import {
  documentHash,
  withRecipientState,
} from './employee-record-recipients.service';

const order = {
  number: 'ZP-2026-00001',
  type: 'OTHER',
  date: new Date('2026-12-01T00:00:00Z'),
  subject: 'Working hours in December',
  content: 'From 9 to 18.',
  files: [{ fileKey: 'b.pdf' }, { fileKey: 'a.pdf' }],
};

const recipient = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  userId: 'u1',
  userName: 'Ivan Petrov',
  notifiedAt: null,
  openedAt: null,
  confirmedAt: null,
  confirmedById: null,
  confirmedHash: null,
  signatureType: 'NONE' as const,
  declinedAt: null,
  declineReason: null,
  ...over,
});

describe('documentHash', () => {
  it('is the same for the same document, whatever the order of its files', () => {
    const shuffled = { ...order, files: [...order.files].reverse() };
    expect(documentHash('employmentOrder', order)).toBe(
      documentHash('employmentOrder', shuffled),
    );
  });

  it('changes when the text changes', () => {
    const edited = { ...order, content: 'From 8 to 17.' };
    expect(documentHash('employmentOrder', edited)).not.toBe(
      documentHash('employmentOrder', order),
    );
  });

  it('changes when a file is added', () => {
    const withFile = {
      ...order,
      files: [...order.files, { fileKey: 'c.pdf' }],
    };
    expect(documentHash('employmentOrder', withFile)).not.toBe(
      documentHash('employmentOrder', order),
    );
  });

  it('ignores fields nobody confirms, such as internal notes', () => {
    expect(documentHash('employmentOrder', { ...order, notes: 'x' })).toBe(
      documentHash('employmentOrder', order),
    );
  });

  it('treats an amount the same as a number and as a decimal string', () => {
    const base = { number: 'TD-1', startDate: new Date('2026-01-01') };
    expect(documentHash('employmentContract', { ...base, salary: 1500 })).toBe(
      documentHash('employmentContract', {
        ...base,
        salary: { toString: () => '1500.00' },
      }),
    );
  });

  it('tells apart two kinds of document with the same fields', () => {
    const doc = { number: 'X-1' };
    expect(documentHash('employmentOrder', doc)).not.toBe(
      documentHash('employmentContract', doc),
    );
  });
});

describe('withRecipientState', () => {
  const hash = documentHash('employmentOrder', order);

  it('a confirmation of the current text is not outdated', () => {
    const doc = withRecipientState('employmentOrder', {
      ...order,
      recipients: [recipient({ confirmedAt: new Date(), confirmedHash: hash })],
    });
    expect(doc.contentHash).toBe(hash);
    expect(doc.recipients[0].outdated).toBe(false);
  });

  it('a confirmation of an earlier text is outdated', () => {
    const doc = withRecipientState('employmentOrder', {
      ...order,
      content: 'Edited after it was confirmed.',
      recipients: [recipient({ confirmedAt: new Date(), confirmedHash: hash })],
    });
    expect(doc.recipients[0].outdated).toBe(true);
  });

  it('someone who has not confirmed is never outdated', () => {
    const doc = withRecipientState('employmentOrder', {
      ...order,
      recipients: [recipient()],
    });
    expect(doc.recipients[0].outdated).toBe(false);
  });

  it('a confirmation carried over from before fingerprints is not outdated', () => {
    const doc = withRecipientState('employmentOrder', {
      ...order,
      recipients: [recipient({ confirmedAt: new Date(), confirmedHash: null })],
    });
    expect(doc.recipients[0].outdated).toBe(false);
  });
});
