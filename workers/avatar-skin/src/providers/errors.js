export class ProviderError extends Error {
  constructor(kind, code, { cause = null, providerRequestId = null, gemsCharged = null, gemsRefunded = 0, chargeCertain = false, detail = null } = {}) {
    super(code, { cause });
    this.name = 'ProviderError';
    this.kind = kind;
    this.code = code;
    this.providerRequestId = providerRequestId;
    this.gemsCharged = gemsCharged;
    this.gemsRefunded = gemsRefunded;
    this.chargeCertain = chargeCertain;
    this.detail = detail;
  }
}
