import { describe, expect, it } from 'vitest';
import { isTerminalStatus, validateOrderTransition } from '../../src/lib/state-machine.js';

const base = {
  orderId: '00000000-0000-0000-0000-000000000001',
  customerId: 'cust-1',
  restaurantId: 'rest-1',
  riderId: 'rider-1',
  paymentStatus: 'SUCCEEDED' as const,
};

describe('Order state machine (M2)', () => {
  it('allows full happy path PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED', () => {
    expect(() =>
      validateOrderTransition({ ...base, from: 'PLACED', to: 'ACCEPTED', actorRole: 'restaurant', actorId: 'rest-1' }),
    ).not.toThrow();

    expect(() =>
      validateOrderTransition({ ...base, from: 'ACCEPTED', to: 'READY', actorRole: 'restaurant', actorId: 'rest-1' }),
    ).not.toThrow();

    expect(() =>
      validateOrderTransition({ ...base, from: 'READY', to: 'PICKED_UP', actorRole: 'rider', actorId: 'rider-1' }),
    ).not.toThrow();

    expect(() =>
      validateOrderTransition({ ...base, from: 'PICKED_UP', to: 'DELIVERED', actorRole: 'rider', actorId: 'rider-1' }),
    ).not.toThrow();
  });

  it('rejects skipping states (PLACED -> READY, PLACED -> DELIVERED)', () => {
    expect(() =>
      validateOrderTransition({ ...base, from: 'PLACED', to: 'READY', actorRole: 'restaurant', actorId: 'rest-1' }),
    ).toThrow(/Cannot transition order from PLACED to READY/);

    expect(() =>
      validateOrderTransition({ ...base, from: 'PLACED', to: 'DELIVERED', actorRole: 'admin', actorId: 'admin-1' }),
    ).toThrow(/Cannot transition order from PLACED to DELIVERED/);
  });

  it('rejects accepting an order before payment succeeds (M6 gate)', () => {
    expect(() =>
      validateOrderTransition({
        ...base,
        paymentStatus: 'PENDING',
        from: 'PLACED',
        to: 'ACCEPTED',
        actorRole: 'restaurant',
        actorId: 'rest-1',
      }),
    ).toThrow(/payment succeeds/);
  });

  it('rejects cancelling after PICKED_UP or DELIVERED', () => {
    expect(() =>
      validateOrderTransition({ ...base, from: 'PICKED_UP', to: 'CANCELLED', actorRole: 'admin', actorId: 'admin-1' }),
    ).toThrow(/Cannot transition/);

    expect(() =>
      validateOrderTransition({ ...base, from: 'DELIVERED', to: 'CANCELLED', actorRole: 'admin', actorId: 'admin-1' }),
    ).toThrow(/Cannot transition/);
  });

  it('allows customer to cancel own order when PLACED or ACCEPTED, but not another customer order', () => {
    expect(() =>
      validateOrderTransition({ ...base, from: 'PLACED', to: 'CANCELLED', actorRole: 'customer', actorId: 'cust-1' }),
    ).not.toThrow();

    expect(() =>
      validateOrderTransition({ ...base, from: 'ACCEPTED', to: 'CANCELLED', actorRole: 'customer', actorId: 'cust-1' }),
    ).not.toThrow();

    expect(() =>
      validateOrderTransition({ ...base, from: 'PLACED', to: 'CANCELLED', actorRole: 'customer', actorId: 'cust-other' }),
    ).toThrow(/only cancel your own order/);

    expect(() =>
      validateOrderTransition({ ...base, from: 'READY', to: 'CANCELLED', actorRole: 'customer', actorId: 'cust-1' }),
    ).toThrow(/not permitted/);
  });

  it('rejects pickup if no rider is assigned or wrong rider attempts it', () => {
    expect(() =>
      validateOrderTransition({
        ...base,
        riderId: null,
        from: 'READY',
        to: 'PICKED_UP',
        actorRole: 'admin',
        actorId: 'admin-1',
      }),
    ).toThrow(/before a rider is assigned/);

    expect(() =>
      validateOrderTransition({
        ...base,
        from: 'READY',
        to: 'PICKED_UP',
        actorRole: 'rider',
        actorId: 'rider-other',
      }),
    ).toThrow(/Only the assigned rider/);
  });

  it('identifies terminal statuses accurately', () => {
    expect(isTerminalStatus('DELIVERED')).toBe(true);
    expect(isTerminalStatus('CANCELLED')).toBe(true);
    expect(isTerminalStatus('READY')).toBe(false);
  });
});
