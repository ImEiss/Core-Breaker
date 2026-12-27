/**
 * In-app purchase scaffold for the Meta Horizon Store.
 *
 * Nothing in the game calls this yet and nothing is locked. The store side works
 * through two web APIs that exist only inside an installed store build: the
 * Digital Goods API lists products and past purchases, the Payment Request API
 * opens the checkout. Everywhere else every method answers quietly.
 *
 * https://developers.meta.com/horizon/documentation/web/ps-iap/
 */

/** TESTING FLAG. While true the full game is free for everyone. Set to false to start selling. */
export const FULL_UNLOCK_FREE: boolean = true;

/** Payment method that identifies Horizon Billing to both APIs. */
const HORIZON_BILLING = 'https://quest.meta.com/billing';

/** The SKU must match the durable add-on created in the Meta developer dashboard. */
export const FULL_UNLOCK = {
  sku: 'full_prestige_deep_sector_unlock',
  title: 'Full Prestige / Deep Sector Unlock',
  /** Shown only when the store cannot supply a localized price. */
  fallbackPrice: '$4.99',
} as const;

export type Entitlement =
  /** The testing flag is on. */
  | 'free'
  | 'owned'
  | 'not-owned'
  /** In a store build, but the store did not answer: do not take anything away from the player. */
  | 'unknown';

export type PurchaseResult = 'owned' | 'cancelled' | 'unavailable' | 'failed';

export interface Product {
  sku: string;
  title: string;
  price: string;
}

interface DigitalGoodsService {
  getDetails(skus: string[]): Promise<Array<{ itemId: string; title: string; price: { currency: string; value: string } }>>;
  listPurchases(): Promise<Array<{ itemId: string; purchaseToken: string }>>;
}

export class Monetization {
  private service: Promise<DigitalGoodsService | null> | null = null;
  private buying: Promise<PurchaseResult> | null = null;

  constructor(private freeForTesting = FULL_UNLOCK_FREE) {}

  /** True only in an installed store build whose billing service answers. */
  async available(): Promise<boolean> {
    return (await this.connect()) !== null;
  }

  async entitlement(): Promise<Entitlement> {
    if (this.freeForTesting) return 'free';
    const service = await this.connect();
    if (!service) return typeof window.getDigitalGoodsService === 'function' ? 'unknown' : 'not-owned';
    try {
      const purchases = await service.listPurchases();
      return purchases.some((p) => p.itemId === FULL_UNLOCK.sku) ? 'owned' : 'not-owned';
    } catch {
      return 'unknown';
    }
  }

  /** The unlock, with the store's localized price when there is one. */
  async product(): Promise<Product> {
    const fallback = { sku: FULL_UNLOCK.sku, title: FULL_UNLOCK.title, price: FULL_UNLOCK.fallbackPrice };
    try {
      const details = await (await this.connect())?.getDetails([FULL_UNLOCK.sku]);
      // The store may drop or reorder items, so match by id.
      const item = details?.find((d) => d.itemId === FULL_UNLOCK.sku);
      if (!item) return fallback;
      const money = new Intl.NumberFormat(navigator.language, { style: 'currency', currency: item.price.currency });
      return { sku: item.itemId, title: item.title, price: money.format(Number(item.price.value)) };
    } catch {
      return fallback;
    }
  }

  /** Open the store checkout. Call it straight from a button press. A second press joins the first. */
  purchase(): Promise<PurchaseResult> {
    this.buying ??= this.checkout().finally(() => (this.buying = null));
    return this.buying;
  }

  private async checkout(): Promise<PurchaseResult> {
    // Never charge for something the game is giving away.
    if (this.freeForTesting) return 'owned';
    if (!(await this.connect()) || typeof PaymentRequest === 'undefined') return 'unavailable';
    const before = await this.entitlement();
    if (before === 'owned') return 'owned';
    // Ownership could not be checked: better no sale than a possible double charge.
    if (before === 'unknown') return 'failed';
    try {
      const request = new PaymentRequest(
        [{ supportedMethods: HORIZON_BILLING, data: { sku: FULL_UNLOCK.sku } }],
        // Required by the web standard; the store shows its own title and price.
        { total: { label: FULL_UNLOCK.title, amount: { currency: 'USD', value: '0' } } },
      );
      const response = await request.show();
      // Until this is called the headset may keep input blocked.
      await response.complete('success');
    } catch (err) {
      return err instanceof DOMException && err.name === 'AbortError' ? 'cancelled' : 'failed';
    }
    // The store's purchase list is the only proof of ownership, not the checkout's own answer.
    return (await this.entitlement()) === 'owned' ? 'owned' : 'failed';
  }

  private connect(): Promise<DigitalGoodsService | null> {
    this.service ??= (async () => {
      try {
        const service = await window.getDigitalGoodsService?.(HORIZON_BILLING);
        return (service as DigitalGoodsService | undefined) ?? null;
      } catch {
        this.service = null; // Refused or offline: ask again next time.
        return null;
      }
    })();
    return this.service;
  }
}

export const monetization = new Monetization();
