import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { InvoicesService } from './invoices.service';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentsService } from '../payments/payments.service';

const mockPayments = {
  create: jest.fn(),
  update: jest.fn(),
  remove: jest.fn(),
  syncPaymentsFromStatus: jest.fn(),
  recalculateOrderState: jest.fn(),
};

const mockPrisma: any = {
  invoice: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    count: jest.fn(),
  },
  order: {
    findFirst: jest.fn(),
    update: jest.fn(),
  },
  company: {
    findUnique: jest.fn(),
  },
  product: {
    findMany: jest.fn(),
  },
  invoiceAdvanceDeduction: {
    findMany: jest.fn(),
  },
  customer: {
    findFirst: jest.fn(),
  },
  // Row lock on the sale and the per-company number lock
  $queryRaw: jest.fn().mockResolvedValue([]),
  $executeRaw: jest.fn().mockResolvedValue(0),
  $transaction: jest.fn(async (cb: any) => cb(mockPrisma)),
};

describe('InvoicesService', () => {
  let service: InvoicesService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InvoicesService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: PaymentsService, useValue: mockPayments },
      ],
    }).compile();
    service = module.get<InvoicesService>(InvoicesService);
  });

  describe('createFromOrder', () => {
    const makeOrder = (status: string) => ({
      id: 'ord1',
      companyId: 'c1',
      status,
      customerName: 'Client',
      customerId: 'cust1',
      shippingAddress: 'Addr',
      shippingCity: 'City',
      shippingPostalCode: '1000',
      subtotal: 1000,
      vatAmount: 200,
      discount: 0,
      total: 1200,
      paymentMethod: 'CASH',
      customer: {
        eik: '123',
        vatNumber: 'BG123',
        address: null,
        city: null,
        postalCode: null,
      },
      items: [
        {
          id: 'oi1',
          productId: 'p1',
          quantity: 10,
          unitPrice: 100,
          vatRate: 20,
          discount: 0,
          subtotal: 1000,
          product: { name: 'Product' },
        },
      ],
    });

    it('locks the sale before reading it, so two requests cannot both pass the checks', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(makeOrder('CONFIRMED'));
      mockPrisma.invoice.findFirst.mockResolvedValue(null);
      mockPrisma.invoice.create.mockResolvedValue({
        id: 'inv1',
        status: 'DRAFT',
      });

      await service.createFromOrder('c1', 'u1', { orderId: 'ord1' } as any);

      const lockCall = mockPrisma.$queryRaw.mock.invocationCallOrder[0];
      const readCall = mockPrisma.order.findFirst.mock.invocationCallOrder[0];
      expect(mockPrisma.$queryRaw.mock.calls[0][0].join('?')).toContain(
        'FOR UPDATE',
      );
      expect(lockCall).toBeLessThan(readCall);
    });

    it('should create invoice from CONFIRMED order', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(makeOrder('CONFIRMED'));
      mockPrisma.invoice.findFirst.mockResolvedValue(null); // for generateInvoiceNumber
      mockPrisma.invoice.create.mockResolvedValue({
        id: 'inv1',
        status: 'DRAFT',
      });

      const result = await service.createFromOrder('c1', 'u1', {
        orderId: 'ord1',
      } as any);
      expect(result.status).toBe('DRAFT');
    });

    it.each([
      ['Монтаж на климатик, 3 ет.', 'Монтаж на климатик, 3 ет.'],
      [null, 'Product'],
    ])(
      'редът на фактурата взима описанието от реда на продажбата (%s), иначе името на продукта',
      async (description, expected) => {
        // Пълна първа фактура (сумата = тоталът на поръчката) → редовете се копират 1:1
        const order = makeOrder('CONFIRMED');
        order.items = [{ ...order.items[0], description }] as any;
        Object.assign(order, { invoicedAmount: 0, paidAmount: 0 });
        mockPrisma.order.findFirst.mockResolvedValue(order);
        mockPrisma.invoice.findFirst.mockResolvedValue(null);
        mockPrisma.invoice.create.mockImplementation(({ data }) =>
          Promise.resolve({ id: 'inv1', status: 'DRAFT', ...data }),
        );

        await service.createFromOrder('c1', 'u1', { orderId: 'ord1' } as any);
        const rows =
          mockPrisma.invoice.create.mock.calls[0][0].data.items.create;
        expect(rows[0].description).toBe(expected);
      },
    );

    it('should reject a REGULAR invoice for part of the remainder (no tax event)', async () => {
      const order = makeOrder('CONFIRMED');
      Object.assign(order, { invoicedAmount: 0, paidAmount: 0 });
      mockPrisma.order.findFirst.mockResolvedValue(order);
      mockPrisma.invoice.findFirst.mockResolvedValue(null);
      await expect(
        service.createFromOrder('c1', 'u1', {
          orderId: 'ord1',
          amount: 13,
        } as any),
      ).rejects.toThrow(BadRequestException);
      expect(mockPrisma.invoice.create).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException when order not found', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(null);
      await expect(
        service.createFromOrder('c1', 'u1', { orderId: 'bad' } as any),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw BadRequestException for PENDING order', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(makeOrder('PENDING'));
      await expect(
        service.createFromOrder('c1', 'u1', { orderId: 'ord1' } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException for DRAFT order', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(makeOrder('DRAFT'));
      await expect(
        service.createFromOrder('c1', 'u1', { orderId: 'ord1' } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should allow creating from PROCESSING order', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(makeOrder('PROCESSING'));
      mockPrisma.invoice.findFirst.mockResolvedValue(null);
      mockPrisma.invoice.create.mockResolvedValue({ id: 'inv1' });

      await expect(
        service.createFromOrder('c1', 'u1', { orderId: 'ord1' } as any),
      ).resolves.toBeDefined();
    });

    it('should allow creating from SHIPPED order', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(makeOrder('SHIPPED'));
      mockPrisma.invoice.findFirst.mockResolvedValue(null);
      mockPrisma.invoice.create.mockResolvedValue({ id: 'inv1' });

      await expect(
        service.createFromOrder('c1', 'u1', { orderId: 'ord1' } as any),
      ).resolves.toBeDefined();
    });

    it('should allow creating from DELIVERED order', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(makeOrder('DELIVERED'));
      mockPrisma.invoice.findFirst.mockResolvedValue(null);
      mockPrisma.invoice.create.mockResolvedValue({ id: 'inv1' });

      await expect(
        service.createFromOrder('c1', 'u1', { orderId: 'ord1' } as any),
      ).resolves.toBeDefined();
    });

    it('should generate fiscal invoice number as 10-digit only (ЗДДС чл. 114, ал. 1, т. 4)', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(makeOrder('CONFIRMED'));
      mockPrisma.invoice.findFirst.mockResolvedValue({
        invoiceNumber: '0000000007',
      });
      mockPrisma.invoice.create.mockImplementation(({ data }) =>
        Promise.resolve({ id: 'inv1', ...data }),
      );

      const result = await service.createFromOrder('c1', 'u1', {
        orderId: 'ord1',
      } as any);
      expect(result.invoiceNumber).toBe('0000000008');
    });

    it('should denormalize order customer data when no bill-to override is given', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(makeOrder('CONFIRMED'));
      mockPrisma.invoice.findFirst.mockResolvedValue(null);
      mockPrisma.invoice.create.mockImplementation(({ data }) =>
        Promise.resolve({ id: 'inv1', ...data }),
      );

      const result = await service.createFromOrder('c1', 'u1', {
        orderId: 'ord1',
      } as any);
      expect(result.customerId).toBe('cust1');
      expect(result.customerName).toBe('Client');
      expect(result.customerEik).toBe('123');
      expect(result.customerAddress).toBe('Addr'); // shipping address wins (legacy)
      expect(mockPrisma.customer.findFirst).not.toHaveBeenCalled();
    });

    it('should bill a different customer when billToCustomerId is given (bill-to override)', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(makeOrder('CONFIRMED'));
      mockPrisma.invoice.findFirst.mockResolvedValue(null);
      mockPrisma.customer.findFirst.mockResolvedValue({
        id: 'firm1',
        type: 'COMPANY',
        companyName: 'Фирма ЕООД',
        eik: '999888777',
        vatNumber: 'BG999888777',
        address: 'ул. Управление 1',
        city: 'София',
        postalCode: '1407',
      });
      mockPrisma.invoice.create.mockImplementation(({ data }) =>
        Promise.resolve({ id: 'inv1', ...data }),
      );

      const result = await service.createFromOrder('c1', 'u1', {
        orderId: 'ord1',
        billToCustomerId: 'firm1',
      } as any);

      // Scoped lookup (IDOR guard)
      expect(mockPrisma.customer.findFirst).toHaveBeenCalledWith({
        where: { id: 'firm1', companyId: 'c1' },
      });
      // Invoice carries the bill-to company, not the order's individual
      expect(result.customerId).toBe('firm1');
      expect(result.customerName).toBe('Фирма ЕООД');
      expect(result.customerEik).toBe('999888777');
      expect(result.customerVatNumber).toBe('BG999888777');
      // Company registered address, NOT the order's shipping address
      expect(result.customerAddress).toBe('ул. Управление 1');
      expect(result.customerCity).toBe('София');
    });

    it('should inherit bill-to from order.billToCustomerId when dialog gives no override', async () => {
      mockPrisma.order.findFirst.mockResolvedValue({
        ...makeOrder('CONFIRMED'),
        billToCustomerId: 'firm1',
      });
      mockPrisma.invoice.findFirst.mockResolvedValue(null);
      mockPrisma.customer.findFirst.mockResolvedValue({
        id: 'firm1',
        type: 'COMPANY',
        companyName: 'Фирма ЕООД',
        eik: '999888777',
        vatNumber: 'BG999888777',
        address: 'ул. Управление 1',
        city: 'София',
        postalCode: '1407',
      });
      mockPrisma.invoice.create.mockImplementation(({ data }) =>
        Promise.resolve({ id: 'inv1', ...data }),
      );

      const result = await service.createFromOrder('c1', 'u1', {
        orderId: 'ord1',
      } as any);
      expect(result.customerId).toBe('firm1');
      expect(result.customerEik).toBe('999888777');
    });

    it('should prefer the dialog override over order.billToCustomerId', async () => {
      mockPrisma.order.findFirst.mockResolvedValue({
        ...makeOrder('CONFIRMED'),
        billToCustomerId: 'firm1',
      });
      mockPrisma.invoice.findFirst.mockResolvedValue(null);
      mockPrisma.customer.findFirst.mockResolvedValue({
        id: 'firm2',
        type: 'COMPANY',
        companyName: 'Друга Фирма ООД',
        eik: '111222333',
        vatNumber: null,
        address: null,
        city: null,
        postalCode: null,
      });
      mockPrisma.invoice.create.mockImplementation(({ data }) =>
        Promise.resolve({ id: 'inv1', ...data }),
      );

      const result = await service.createFromOrder('c1', 'u1', {
        orderId: 'ord1',
        billToCustomerId: 'firm2',
      } as any);
      expect(mockPrisma.customer.findFirst).toHaveBeenCalledWith({
        where: { id: 'firm2', companyId: 'c1' },
      });
      expect(result.customerId).toBe('firm2');
    });

    it('should throw NotFoundException when bill-to customer is not in the company', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(makeOrder('CONFIRMED'));
      mockPrisma.customer.findFirst.mockResolvedValue(null);

      await expect(
        service.createFromOrder('c1', 'u1', {
          orderId: 'ord1',
          billToCustomerId: 'foreign',
        } as any),
      ).rejects.toThrow(NotFoundException);
      expect(mockPrisma.invoice.create).not.toHaveBeenCalled();
    });
  });

  describe('issue', () => {
    it('should issue a DRAFT invoice', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'DRAFT',
      });
      mockPrisma.invoice.update.mockResolvedValue({
        id: 'inv1',
        status: 'ISSUED',
      });

      const result = await service.issue('c1', 'inv1');
      expect(result.status).toBe('ISSUED');
    });

    it('should throw BadRequestException when issuing non-DRAFT', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'ISSUED',
      });
      await expect(service.issue('c1', 'inv1')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('recordPayment', () => {
    it('should record full payment and set status to PAID', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'ISSUED',
        paidAmount: 0,
        total: 1000,
        paymentMethod: 'CASH',
      });
      mockPrisma.invoice.update.mockImplementation(({ data }) =>
        Promise.resolve({ id: 'inv1', ...data }),
      );

      const result = await service.recordPayment('c1', 'inv1', {
        amount: 1000,
      } as any);
      expect(result.status).toBe('PAID');
      expect(result.paidAmount).toBe(1000);
    });

    it('should record partial payment and set status to PARTIALLY_PAID', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'ISSUED',
        paidAmount: 0,
        total: 1000,
        paymentMethod: 'CASH',
      });
      mockPrisma.invoice.update.mockImplementation(({ data }) =>
        Promise.resolve({ id: 'inv1', ...data }),
      );

      const result = await service.recordPayment('c1', 'inv1', {
        amount: 500,
      } as any);
      expect(result.status).toBe('PARTIALLY_PAID');
      expect(result.paidAmount).toBe(500);
    });

    it('should cap paidAmount at total (overpay protection)', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'ISSUED',
        paidAmount: 900,
        total: 1000,
        paymentMethod: 'CASH',
      });
      mockPrisma.invoice.update.mockImplementation(({ data }) =>
        Promise.resolve({ id: 'inv1', ...data }),
      );

      const result = await service.recordPayment('c1', 'inv1', {
        amount: 500,
      } as any);
      // 900 + 500 = 1400, but capped at 1000
      expect(result.paidAmount).toBe(1000);
      expect(result.status).toBe('PAID');
    });

    it('should throw BadRequestException when paying DRAFT invoice', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'DRAFT',
      });
      await expect(
        service.recordPayment('c1', 'inv1', { amount: 100 } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when paying CANCELLED invoice', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'CANCELLED',
      });
      await expect(
        service.recordPayment('c1', 'inv1', { amount: 100 } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw BadRequestException when paying already PAID invoice', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'PAID',
      });
      await expect(
        service.recordPayment('c1', 'inv1', { amount: 100 } as any),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('cancel', () => {
    it('should cancel DRAFT invoice', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'DRAFT',
      });
      mockPrisma.invoice.update.mockResolvedValue({
        id: 'inv1',
        status: 'CANCELLED',
      });

      const result = await service.cancel('c1', 'inv1');
      expect(result.status).toBe('CANCELLED');
    });

    it('should cancel ISSUED invoice', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'ISSUED',
      });
      mockPrisma.invoice.update.mockResolvedValue({
        id: 'inv1',
        status: 'CANCELLED',
      });

      const result = await service.cancel('c1', 'inv1');
      expect(result.status).toBe('CANCELLED');
    });

    it('should throw BadRequestException when cancelling PAID invoice', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'PAID',
      });
      await expect(service.cancel('c1', 'inv1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException when cancelling PARTIALLY_PAID invoice', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'PARTIALLY_PAID',
      });
      await expect(service.cancel('c1', 'inv1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException when cancelling already CANCELLED invoice', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'CANCELLED',
      });
      await expect(service.cancel('c1', 'inv1')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('remove', () => {
    it('should remove DRAFT invoice', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'DRAFT',
      });
      mockPrisma.invoice.delete.mockResolvedValue({});

      const result = await service.remove('c1', 'inv1');
      expect(mockPrisma.invoice.delete).toHaveBeenCalledWith({
        where: { id: 'inv1' },
      });
    });

    it('should throw BadRequestException when removing non-DRAFT invoice', async () => {
      mockPrisma.invoice.findFirst.mockResolvedValue({
        id: 'inv1',
        status: 'ISSUED',
      });
      await expect(service.remove('c1', 'inv1')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('createAdvance', () => {
    const baseOrder = {
      id: 'ord1',
      orderNumber: 'ORD-1',
      companyId: 'c1',
      status: 'CONFIRMED',
      customerName: 'Client',
      customerId: 'cust1',
      shippingAddress: 'Addr',
      shippingCity: 'City',
      shippingPostalCode: '1000',
      subtotal: 1000,
      vatAmount: 200,
      discount: 0,
      total: 1200,
      advancedAmount: 0,
      paymentMethod: 'BANK_TRANSFER',
      customer: {
        eik: '123',
        vatNumber: 'BG123',
        address: null,
        city: null,
        postalCode: null,
      },
    };

    it('should create ADVANCE invoice on unified fiscal sequence and update order.advancedAmount', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(baseOrder);
      mockPrisma.invoice.count
        .mockResolvedValueOnce(0) // conflicting REGULAR/FINAL guard
        .mockResolvedValueOnce(0); // numbering count for fiscal sequence
      mockPrisma.invoice.create.mockResolvedValue({
        id: 'avn1',
        type: 'ADVANCE',
      });
      mockPrisma.order.update.mockResolvedValue({});
      // 1st findFirst = numbering, 2nd = re-fetch after recalculateOrderState
      mockPrisma.invoice.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 'avn1', type: 'ADVANCE', status: 'PAID' });

      const result = await service.createAdvance('c1', 'u1', {
        orderId: 'ord1',
        amount: 360,
      } as any);
      // Авансът не записва плащане сам; вече въведените по продажбата се
      // разпределят FIFO по фактурите (recalculateOrderState)
      expect(mockPayments.recalculateOrderState).toHaveBeenCalledWith(
        expect.anything(),
        'ord1',
      );
      expect(mockPrisma.payment?.create ?? jest.fn()).not.toHaveBeenCalled();
      expect(result).toEqual(
        expect.objectContaining({ id: 'avn1', status: 'PAID' }),
      );

      expect(mockPrisma.invoice.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            // ЗДДС чл. 114, ал. 1, т. 4 — десетразряден номер, само арабски цифри
            invoiceNumber: expect.stringMatching(/^\d{10}$/),
            type: 'ADVANCE',
            status: 'ISSUED',
            total: 360,
            // 360/1200 = 0.30 → subtotal 300, vat 60
            subtotal: 300,
            vatAmount: 60,
          }),
        }),
      );
      expect(mockPrisma.order.update).toHaveBeenCalledWith({
        where: { id: 'ord1' },
        data: { advancedAmount: 360 },
      });
    });

    it('should reject ADVANCE > order remainder', async () => {
      mockPrisma.order.findFirst.mockResolvedValue({
        ...baseOrder,
        advancedAmount: 1000,
      });
      mockPrisma.invoice.count.mockResolvedValue(0);

      await expect(
        service.createAdvance('c1', 'u1', {
          orderId: 'ord1',
          amount: 500,
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject ADVANCE if REGULAR/FINAL already exist on order', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(baseOrder);
      mockPrisma.invoice.count.mockResolvedValueOnce(1); // conflict found

      await expect(
        service.createAdvance('c1', 'u1', {
          orderId: 'ord1',
          amount: 100,
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject ADVANCE on non-confirmed order', async () => {
      mockPrisma.order.findFirst.mockResolvedValue({
        ...baseOrder,
        status: 'PENDING',
      });
      await expect(
        service.createAdvance('c1', 'u1', {
          orderId: 'ord1',
          amount: 100,
        } as any),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('createFinal', () => {
    const baseOrder = {
      id: 'ord1',
      orderNumber: 'ORD-1',
      companyId: 'c1',
      status: 'CONFIRMED',
      customerName: 'Client',
      customerId: 'cust1',
      shippingAddress: 'Addr',
      shippingCity: 'City',
      shippingPostalCode: '1000',
      subtotal: 1000,
      vatAmount: 200,
      discount: 0,
      total: 1200,
      invoicedAmount: 0,
      paymentMethod: 'BANK_TRANSFER',
      customer: {
        eik: '123',
        vatNumber: 'BG123',
        address: null,
        city: null,
        postalCode: null,
      },
      items: [
        {
          id: 'oi1',
          productId: 'p1',
          quantity: 10,
          unitPrice: 100,
          vatRate: 20,
          discount: 0,
          subtotal: 1000,
          product: { name: 'Product' },
        },
      ],
    };

    const advance = (over: any = {}) => ({
      id: 'avn1',
      type: 'ADVANCE',
      orderId: 'ord1',
      status: 'PAID',
      invoiceNumber: 'AVN-0000000001',
      subtotal: 250,
      vatAmount: 50,
      total: 300,
      paidAmount: 300,
      deductedInFinals: [],
      ...over,
    });

    it('should create FINAL with one ADVANCE deducted, status=PAID when advances cover', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(baseOrder);
      mockPrisma.invoice.findMany.mockResolvedValue([
        advance({ subtotal: 1000, vatAmount: 200, total: 1200 }),
      ]);
      mockPrisma.invoice.count.mockResolvedValue(0); // numbering
      mockPrisma.invoice.create.mockResolvedValue({
        id: 'final1',
        type: 'FINAL',
      });
      mockPrisma.invoice.findFirst
        .mockResolvedValueOnce(null) // generateInvoiceNumber — no prior fiscal invoice
        .mockResolvedValueOnce({
          id: 'final1',
          type: 'FINAL',
          status: 'PAID',
          total: 0,
        }); // findOne re-fetch
      mockPrisma.order.update.mockResolvedValue({});

      await service.createFinal('c1', 'u1', {
        orderId: 'ord1',
        advanceInvoiceIds: ['avn1'],
      } as any);

      expect(mockPrisma.invoice.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'FINAL',
            status: 'PAID',
            total: 0, // fully covered
            advanceDeductions: {
              create: [
                expect.objectContaining({
                  advanceInvoiceId: 'avn1',
                  total: 1200,
                }),
              ],
            },
          }),
        }),
      );
    });

    it('should compute remainder correctly with partial advance', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(baseOrder);
      mockPrisma.invoice.findMany.mockResolvedValue([advance()]); // 300 advance on 1200 order → 900 remainder
      mockPrisma.invoice.count.mockResolvedValue(0);
      mockPrisma.invoice.create.mockResolvedValue({ id: 'final1' });
      mockPrisma.invoice.findFirst
        .mockResolvedValueOnce(null) // generateInvoiceNumber
        .mockResolvedValueOnce({ id: 'final1', type: 'FINAL', total: 900 }); // findOne re-fetch
      mockPrisma.order.update.mockResolvedValue({});

      await service.createFinal('c1', 'u1', {
        orderId: 'ord1',
        advanceInvoiceIds: ['avn1'],
      } as any);

      expect(mockPrisma.invoice.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'FINAL',
            total: 900,
            subtotal: 750,
            vatAmount: 150,
          }),
        }),
      );
    });

    it('should reject when advance is on different order', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(baseOrder);
      mockPrisma.invoice.findMany.mockResolvedValue([
        advance({ orderId: 'other-order' }),
      ]);

      await expect(
        service.createFinal('c1', 'u1', {
          orderId: 'ord1',
          advanceInvoiceIds: ['avn1'],
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject when advance already deducted in another final', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(baseOrder);
      mockPrisma.invoice.findMany.mockResolvedValue([
        advance({ deductedInFinals: [{ id: 'd1' }] }),
      ]);

      await expect(
        service.createFinal('c1', 'u1', {
          orderId: 'ord1',
          advanceInvoiceIds: ['avn1'],
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject when picked invoice is not an advance', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(baseOrder);
      mockPrisma.invoice.findMany.mockResolvedValue([
        advance({ type: 'REGULAR' }),
      ]);

      await expect(
        service.createFinal('c1', 'u1', {
          orderId: 'ord1',
          advanceInvoiceIds: ['avn1'],
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject empty advanceInvoiceIds', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(baseOrder);

      await expect(
        service.createFinal('c1', 'u1', {
          orderId: 'ord1',
          advanceInvoiceIds: [],
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject when sum of advances exceeds order total', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(baseOrder);
      mockPrisma.invoice.findMany.mockResolvedValue([
        advance({ subtotal: 1500, vatAmount: 300, total: 1800 }),
      ]);

      await expect(
        service.createFinal('c1', 'u1', {
          orderId: 'ord1',
          advanceInvoiceIds: ['avn1'],
        } as any),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('cancel — advance/final guards', () => {
    it('should block cancelling an ADVANCE that is deducted in active FINAL', async () => {
      const advance = {
        id: 'avn1',
        companyId: 'c1',
        type: 'ADVANCE',
        status: 'ISSUED',
        total: 300,
        orderId: 'ord1',
      };
      mockPrisma.invoice.findFirst.mockResolvedValue(advance);
      mockPrisma.invoiceAdvanceDeduction.findMany.mockResolvedValue([
        { id: 'd1', finalInvoice: { id: 'fin1', status: 'ISSUED' } },
      ]);

      await expect(service.cancel('c1', 'avn1')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should allow cancelling ADVANCE if its FINAL is already cancelled', async () => {
      const advance = {
        id: 'avn1',
        companyId: 'c1',
        type: 'ADVANCE',
        status: 'ISSUED',
        total: 300,
        orderId: 'ord1',
      };
      mockPrisma.invoice.findFirst.mockResolvedValue(advance);
      mockPrisma.invoiceAdvanceDeduction.findMany.mockResolvedValue([
        { id: 'd1', finalInvoice: { id: 'fin1', status: 'CANCELLED' } },
      ]);
      mockPrisma.invoice.update.mockResolvedValue({
        ...advance,
        status: 'CANCELLED',
      });
      mockPrisma.order.update.mockResolvedValue({});

      await expect(service.cancel('c1', 'avn1')).resolves.toBeDefined();
      expect(mockPrisma.order.update).toHaveBeenCalledWith({
        where: { id: 'ord1' },
        data: { advancedAmount: { decrement: 300 } },
      });
    });
  });
});
