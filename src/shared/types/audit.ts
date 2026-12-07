export interface AuditEntry {
  id: string;
  /** Stellar public key of the user who performed the action. */
  actor: string;
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  createdAt: string;
}
