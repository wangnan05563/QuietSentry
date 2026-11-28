export type LegalStatus = "pending" | "accepted" | "declined";

const STORAGE_KEY = "quietsentry.console.legal-use.v1";

export function readLegalStatus(storage: Pick<Storage, "getItem"> = window.localStorage): LegalStatus {
  const value = storage.getItem(STORAGE_KEY);
  return value === "accepted" || value === "declined" ? value : "pending";
}

export function saveLegalStatus(
  status: Exclude<LegalStatus, "pending">,
  storage: Pick<Storage, "setItem"> = window.localStorage,
): void {
  storage.setItem(STORAGE_KEY, status);
}

export function clearLegalStatus(storage: Pick<Storage, "removeItem"> = window.localStorage): void {
  storage.removeItem(STORAGE_KEY);
}
