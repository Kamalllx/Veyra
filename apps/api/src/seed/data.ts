import type { HandlingCapability, MaterialInput, Role, Uom, WarehouseInput } from '@veyra/contracts';

/**
 * Synthetic demonstration data. Warehouse names, people, costs and quantities are fictional and
 * do not represent ZETWERK or any real company's operations. Route costs are planning assumptions,
 * not carrier quotations.
 */

export const ORG = { name: 'Veyra Demo Manufacturing (synthetic)', slug: 'veyra-demo' };

export const WAREHOUSES: WarehouseInput[] = [
  { code: 'BLR-01', name: 'Bengaluru Central DC', type: 'CENTRAL', address: { line1: 'Plot 14, Bommasandra Industrial Area', city: 'Bengaluru', state: 'Karnataka', country: 'India', postalCode: '560099' }, geo: { lat: 12.9716, lng: 77.5946 }, capabilities: ['HAZMAT', 'TEMPERATURE_CONTROLLED', 'FRAGILE'], contactName: 'Anika Rao', contactEmail: 'blr.dc@veyra.demo', notes: 'Primary distribution centre for southern plants.' },
  { code: 'PNQ-01', name: 'Pune Assembly Plant Store', type: 'FACTORY', address: { line1: 'Gat 112, Chakan MIDC Phase II', city: 'Pune', state: 'Maharashtra', country: 'India', postalCode: '410501' }, geo: { lat: 18.5204, lng: 73.8567 }, capabilities: ['FRAGILE'], contactName: 'Vikram Kulkarni', contactEmail: 'pune.store@veyra.demo' },
  { code: 'MAA-01', name: 'Chennai Port Hub', type: 'REGIONAL', address: { line1: 'SIPCOT Industrial Park, Sriperumbudur', city: 'Chennai', state: 'Tamil Nadu', country: 'India', postalCode: '602105' }, geo: { lat: 13.0827, lng: 80.2707 }, capabilities: ['HAZMAT', 'OVERSIZED'], contactName: 'Meena Subramanian', contactEmail: 'chennai.hub@veyra.demo' },
  { code: 'BOM-01', name: 'Mumbai Bhiwandi Warehouse', type: 'REGIONAL', address: { line1: 'Building C4, Rahnal Logistics Park', city: 'Bhiwandi', state: 'Maharashtra', country: 'India', postalCode: '421302' }, geo: { lat: 19.2967, lng: 73.0631 }, capabilities: ['HAZMAT', 'FRAGILE'], contactName: 'Farhan Shaikh', contactEmail: 'mumbai.wh@veyra.demo' },
  { code: 'DEL-01', name: 'Delhi NCR Depot', type: 'REGIONAL', address: { line1: 'Sector 37, Bilaspur Road', city: 'Gurugram', state: 'Haryana', country: 'India', postalCode: '122413' }, geo: { lat: 28.4595, lng: 77.0266 }, capabilities: ['TEMPERATURE_CONTROLLED'], contactName: 'Harpreet Gill', contactEmail: 'ncr.depot@veyra.demo' },
  { code: 'HYD-01', name: 'Hyderabad Fabrication Yard', type: 'FACTORY', address: { line1: 'Survey 71, Pashamylaram IDA', city: 'Hyderabad', state: 'Telangana', country: 'India', postalCode: '502307' }, geo: { lat: 17.385, lng: 78.4867 }, capabilities: ['OVERSIZED', 'HAZMAT'], contactName: 'Sai Prakash', contactEmail: 'hyd.yard@veyra.demo' },
  { code: 'AMD-01', name: 'Ahmedabad Supplier Consolidation Site', type: 'SUPPLIER_SITE', address: { line1: 'Changodar Industrial Estate', city: 'Ahmedabad', state: 'Gujarat', country: 'India', postalCode: '382213' }, geo: { lat: 23.0225, lng: 72.5714 }, capabilities: ['OVERSIZED'], contactName: 'Nirav Patel', contactEmail: 'amd.site@veyra.demo' },
  { code: 'CCU-01', name: 'Kolkata East Transit Hub', type: 'TRANSIT_HUB', address: { line1: 'Dankuni Logistics Park', city: 'Kolkata', state: 'West Bengal', country: 'India', postalCode: '712311' }, geo: { lat: 22.5726, lng: 88.3639 }, capabilities: [], contactName: 'Sourav Das', contactEmail: 'east.hub@veyra.demo' },
];

/** Approximate road distances (km) used to derive synthetic route costs and lead times. */
export const DISTANCE_KM: Record<string, number> = {
  'BLR-01|PNQ-01': 840, 'BLR-01|MAA-01': 350, 'BLR-01|BOM-01': 985, 'BLR-01|DEL-01': 2150, 'BLR-01|HYD-01': 570, 'BLR-01|AMD-01': 1490, 'BLR-01|CCU-01': 1870,
  'PNQ-01|MAA-01': 1180, 'PNQ-01|BOM-01': 150, 'PNQ-01|DEL-01': 1450, 'PNQ-01|HYD-01': 560, 'PNQ-01|AMD-01': 660, 'PNQ-01|CCU-01': 1900,
  'MAA-01|BOM-01': 1330, 'MAA-01|DEL-01': 2200, 'MAA-01|HYD-01': 630, 'MAA-01|AMD-01': 1850, 'MAA-01|CCU-01': 1670,
  'BOM-01|DEL-01': 1400, 'BOM-01|HYD-01': 710, 'BOM-01|AMD-01': 530, 'BOM-01|CCU-01': 1960,
  'DEL-01|HYD-01': 1550, 'DEL-01|AMD-01': 950, 'DEL-01|CCU-01': 1530,
  'HYD-01|AMD-01': 1200, 'HYD-01|CCU-01': 1500,
  'AMD-01|CCU-01': 2050,
};

/** Hand-tuned lanes for the golden demo (spec §9.4): BLR→PNQ ₹8/unit 48h, MAA→PNQ ₹12/unit 72h. */
export const LANE_OVERRIDES: Record<string, { costPerUnitPaise: number; leadTimeHours: number }> = {
  'BLR-01>PNQ-01': { costPerUnitPaise: 800, leadTimeHours: 48 },
  'MAA-01>PNQ-01': { costPerUnitPaise: 1200, leadTimeHours: 72 },
};

export interface SeedMaterial extends Omit<MaterialInput, 'handlingRequirements' | 'specifications' | 'trackingMode' | 'freightFactorBp' | 'defaultSafetyStock' | 'defaultTargetStock'> {
  handlingRequirements?: HandlingCapability[];
  trackingMode?: 'NONE' | 'LOT';
  freightFactorBp?: number;
  specifications?: { key: string; value: string }[];
  /** Display-unit safety/target used for every position (scaled to base units by the seeder). */
  safety: number;
  target: number;
  stockedAt: string[];
  lots?: string[];
}

const m = (sku: string, name: string, category: string, uom: Uom, safety: number, target: number, stockedAt: string[], extra: Partial<SeedMaterial> = {}): SeedMaterial => ({ sku, name, category, uom, safety, target, stockedAt, ...extra });

export const MATERIALS: SeedMaterial[] = [
  m('BRG-6205', 'Deep groove ball bearing 6205-2RS', 'Bearings', 'PCS', 0, 0, ['BLR-01', 'PNQ-01', 'MAA-01'], { specifications: [{ key: 'Bore', value: '25 mm' }, { key: 'OD', value: '52 mm' }, { key: 'Seal', value: '2RS rubber' }], description: 'Golden demo material — balances set explicitly by the seeder.' }),
  m('BRG-6308', 'Deep groove ball bearing 6308-ZZ', 'Bearings', 'PCS', 120, 260, ['BLR-01', 'PNQ-01', 'BOM-01', 'HYD-01']),
  m('BRG-32210', 'Tapered roller bearing 32210', 'Bearings', 'PCS', 60, 140, ['BLR-01', 'MAA-01', 'DEL-01', 'HYD-01']),
  m('BRG-UCP208', 'Pillow block bearing UCP208', 'Bearings', 'PCS', 40, 90, ['PNQ-01', 'BOM-01', 'AMD-01']),
  m('FST-M12-HEX', 'Hex bolt M12 x 60 Gr 8.8 zinc plated', 'Fasteners', 'BOX', 80, 200, ['BLR-01', 'PNQ-01', 'MAA-01', 'BOM-01', 'DEL-01', 'HYD-01'], { specifications: [{ key: 'Pack', value: '100 pcs/box' }] }),
  m('FST-M16-NUT', 'Hex nut M16 Gr 10 (box of 200)', 'Fasteners', 'BOX', 50, 120, ['BLR-01', 'PNQ-01', 'HYD-01', 'AMD-01']),
  m('FST-WSH-M12', 'Spring washer M12 (box of 500)', 'Fasteners', 'BOX', 30, 80, ['BLR-01', 'MAA-01', 'BOM-01']),
  m('STL-CR-2MM', 'Cold rolled steel coil 2.0 mm IS 513', 'Raw Steel', 'KG', 4000, 9000, ['PNQ-01', 'HYD-01', 'AMD-01', 'MAA-01'], { trackingMode: 'LOT', freightFactorBp: 6000, lots: ['HT-24A117', 'HT-24A209'], handlingRequirements: ['OVERSIZED'] }),
  m('STL-HR-6MM', 'Hot rolled plate 6 mm E250', 'Raw Steel', 'KG', 6000, 14000, ['HYD-01', 'AMD-01', 'MAA-01'], { trackingMode: 'LOT', freightFactorBp: 6000, lots: ['HR-6-3301', 'HR-6-3342'], handlingRequirements: ['OVERSIZED'] }),
  m('STL-ISMB-200', 'ISMB 200 structural beam (6 m)', 'Raw Steel', 'PCS', 40, 100, ['HYD-01', 'AMD-01', 'MAA-01'], { handlingRequirements: ['OVERSIZED'], freightFactorBp: 40_000 }),
  m('ELC-CBL-4C16', 'Armoured copper cable 4C x 16 sq mm', 'Electrical', 'M', 800, 2000, ['BLR-01', 'DEL-01', 'BOM-01', 'PNQ-01'], { freightFactorBp: 2000 }),
  m('ELC-MCB-32A', 'MCB 32A triple pole C-curve', 'Electrical', 'PCS', 60, 150, ['BLR-01', 'DEL-01', 'PNQ-01', 'CCU-01']),
  m('ELC-CTR-25A', 'Contactor 25A 415V AC3', 'Electrical', 'PCS', 30, 80, ['BLR-01', 'BOM-01', 'DEL-01']),
  m('ELC-VFD-7K5', 'Variable frequency drive 7.5 kW', 'Electrical', 'PCS', 4, 10, ['BLR-01', 'PNQ-01', 'DEL-01'], { handlingRequirements: ['FRAGILE'], freightFactorBp: 80_000 }),
  m('HYD-HOSE-1/2', 'Hydraulic hose 1/2" 2SN', 'Hydraulics', 'M', 300, 700, ['PNQ-01', 'HYD-01', 'MAA-01', 'BOM-01'], { freightFactorBp: 3000 }),
  m('HYD-CYL-63', 'Hydraulic cylinder 63 bore 200 stroke', 'Hydraulics', 'PCS', 8, 20, ['PNQ-01', 'HYD-01', 'BLR-01'], { freightFactorBp: 30_000 }),
  m('HYD-OIL-68', 'Hydraulic oil ISO VG 68', 'Hydraulics', 'L', 400, 1000, ['PNQ-01', 'HYD-01', 'BOM-01', 'MAA-01']),
  m('CHM-SOLV-THN', 'Industrial thinner (flammable)', 'Chemicals', 'L', 200, 500, ['BLR-01', 'MAA-01', 'BOM-01', 'HYD-01'], { handlingRequirements: ['HAZMAT'] }),
  m('CHM-PRIMER-ZN', 'Zinc-rich epoxy primer', 'Chemicals', 'L', 150, 400, ['BLR-01', 'MAA-01', 'HYD-01'], { handlingRequirements: ['HAZMAT'], trackingMode: 'LOT', lots: ['PR-2611', 'PR-2647'] }),
  m('CHM-ADH-EPX', 'Structural epoxy adhesive (temperature controlled)', 'Chemicals', 'KG', 40, 100, ['BLR-01', 'DEL-01'], { handlingRequirements: ['TEMPERATURE_CONTROLLED'] }),
  m('PKG-PLT-1210', 'Heat-treated pallet 1200 x 1000', 'Packaging', 'PCS', 150, 400, ['BLR-01', 'PNQ-01', 'MAA-01', 'BOM-01', 'DEL-01', 'CCU-01']),
  m('PKG-STRAP-PET', 'PET strapping roll 16 mm', 'Packaging', 'PCS', 40, 100, ['BLR-01', 'PNQ-01', 'BOM-01', 'CCU-01']),
  m('CST-GBX-H200', 'Gearbox housing casting H200 (machined)', 'Castings', 'PCS', 20, 50, ['PNQ-01', 'HYD-01', 'AMD-01'], { freightFactorBp: 25_000 }),
  m('CST-FLG-DN150', 'Ductile iron flange DN150', 'Castings', 'PCS', 30, 80, ['MAA-01', 'HYD-01', 'AMD-01']),
  m('TL-DRL-HSS10', 'HSS twist drill 10 mm (pack of 10)', 'Tooling', 'BOX', 15, 40, ['BLR-01', 'PNQ-01', 'HYD-01']),
  m('TL-INS-CNMG', 'Carbide insert CNMG 120408 (box of 10)', 'Tooling', 'BOX', 25, 60, ['PNQ-01', 'HYD-01', 'BLR-01']),
  m('CON-WLD-E7018', 'Welding electrode E7018 3.15 mm', 'Consumables', 'KG', 200, 500, ['HYD-01', 'MAA-01', 'AMD-01', 'PNQ-01']),
  m('CON-GRD-DSC', 'Grinding disc 4" (box of 25)', 'Consumables', 'BOX', 40, 100, ['HYD-01', 'PNQ-01', 'BLR-01', 'MAA-01']),
  m('CON-GLV-NIT', 'Nitrile work gloves (pair)', 'Consumables', 'PCS', 500, 1200, ['BLR-01', 'PNQ-01', 'MAA-01', 'HYD-01', 'DEL-01', 'BOM-01']),
  m('CON-PPE-HLM', 'Safety helmet IS 2925', 'Consumables', 'PCS', 60, 150, ['BLR-01', 'PNQ-01', 'HYD-01', 'DEL-01']),
];

export interface SeedUser {
  email: string;
  name: string;
  role: Role;
  warehouses: string[];
}

export const USERS: SeedUser[] = [
  { email: 'admin@veyra.demo', name: 'Aarav Mehta', role: 'ADMIN', warehouses: [] },
  { email: 'blr.manager@veyra.demo', name: 'Anika Rao', role: 'WAREHOUSE_MANAGER', warehouses: ['BLR-01'] },
  { email: 'pune.manager@veyra.demo', name: 'Vikram Kulkarni', role: 'WAREHOUSE_MANAGER', warehouses: ['PNQ-01'] },
  { email: 'chennai.manager@veyra.demo', name: 'Meena Subramanian', role: 'WAREHOUSE_MANAGER', warehouses: ['MAA-01'] },
  { email: 'west.manager@veyra.demo', name: 'Farhan Shaikh', role: 'WAREHOUSE_MANAGER', warehouses: ['BOM-01', 'AMD-01'] },
  { email: 'north.manager@veyra.demo', name: 'Harpreet Gill', role: 'WAREHOUSE_MANAGER', warehouses: ['DEL-01', 'CCU-01'] },
  { email: 'hyd.manager@veyra.demo', name: 'Sai Prakash', role: 'WAREHOUSE_MANAGER', warehouses: ['HYD-01'] },
  { email: 'pune.operator@veyra.demo', name: 'Rohan Deshpande', role: 'OPERATOR', warehouses: ['PNQ-01'] },
  { email: 'auditor@veyra.demo', name: 'Kavya Iyer', role: 'AUDITOR', warehouses: [] },
];

export const CARRIERS = ['VRL Logistics', 'Gati Express', 'TCI Freight', 'Safexpress', 'Delhivery B2B', 'Blue Dart Surface'];
