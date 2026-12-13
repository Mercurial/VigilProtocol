const HEX_28_BYTES = /^[0-9a-fA-F]{56}$/;

export function assertHash28(value: string, label: string): string {
  const norm = value.trim().toLowerCase();
  if (!HEX_28_BYTES.test(norm)) {
    throw new Error(`Invalid ${label}: expected 56 hex chars, got "${value}"`);
  }
  return norm;
}
