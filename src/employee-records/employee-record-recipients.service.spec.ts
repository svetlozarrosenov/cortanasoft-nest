import {
  EmployeeRecordRecipientsService,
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
  it('adds the fingerprint and leaves the recipients as they are', () => {
    const recipients = [recipient({ confirmedAt: new Date() })];
    const doc = withRecipientState('employmentOrder', { ...order, recipients });
    expect(doc.contentHash).toBe(documentHash('employmentOrder', order));
    expect(doc.recipients).toEqual(recipients);
  });
});

describe('EmployeeRecordRecipientsService', () => {
  const build = (doc: Record<string, unknown> | null, confirmed = 0) => {
    const prisma = {
      employmentOrder: { findFirst: jest.fn().mockResolvedValue(doc) },
      employeeRecordRecipient: {
        count: jest.fn().mockResolvedValue(confirmed),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const audit = { log: jest.fn() };
    const service = new EmployeeRecordRecipientsService(
      prisma as never,
      audit as never,
    );
    return { service, prisma };
  };

  it('a document nobody has confirmed may be deleted', async () => {
    const { service } = build(null, 0);
    await expect(
      service.assertUnconfirmed('c1', 'employmentOrder', 'o1', 'no'),
    ).resolves.toBeUndefined();
  });

  it('a confirmed document is refused with the given message', async () => {
    const { service } = build(null, 1);
    await expect(
      service.assertUnconfirmed('c1', 'employmentOrder', 'o1', 'no'),
    ).rejects.toThrow('no');
  });

  it('a contract also answers for the confirmations of its annexes', async () => {
    const { service, prisma } = build(null, 0);
    await service.assertUnconfirmed('c1', 'employmentContract', 'k1', 'no');
    expect(prisma.employeeRecordRecipient.count).toHaveBeenCalledWith({
      where: {
        companyId: 'c1',
        confirmedAt: { not: null },
        OR: [
          { employmentContractId: 'k1' },
          { employmentAnnex: { contractId: 'k1' } },
        ],
      },
    });
  });

  it('a document is confirmed once', async () => {
    const { service, prisma } = build({
      ...order,
      id: 'o1',
      confirmation: 'ACKNOWLEDGE',
      recipients: [recipient({ confirmedAt: new Date() })],
    });
    await expect(
      service.confirm('c1', 'employmentOrder', 'o1', { id: 'u1' }),
    ).rejects.toThrow('Документът вече е потвърден');
    expect(prisma.employeeRecordRecipient.update).not.toHaveBeenCalled();
  });

  it('signing records the fingerprint of what was signed', async () => {
    const { service, prisma } = build({
      ...order,
      id: 'o1',
      confirmation: 'SIGN',
      recipients: [recipient()],
    });
    await service.confirm('c1', 'employmentOrder', 'o1', { id: 'u1' });
    expect(prisma.employeeRecordRecipient.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          confirmedHash: documentHash('employmentOrder', order),
          signatureType: 'SES',
        }),
      }),
    );
  });
});
