export type Receipt = {
  id: string; barcode: string; cartons: number; remaining: number; reserved: number;
  photos: string[]; note: string; created_at: string; created_by: string;
  claimed_at: string | null; claimed_by: string | null; inbound_id: string | null;
  auto_claim: boolean;
};
export type Allocation = {
  id: string; receipt_id: string; batch_id: string; requested: number;
  approved: number | null; note: string;
};
export const temporary = (id: string) => id.startsWith('tmp-');
