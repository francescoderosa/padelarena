import { ProviderError } from './errors.js';

export class AvatarProvider {
  constructor(env) {
    this.env = env;
    this.name = 'abstract';
    this.model = null;
    this.isAsynchronous = true;
  }

  reserveCredits() {
    return 1;
  }

  async submit() {
    throw new ProviderError('definite_failure', 'PROVIDER_UNAVAILABLE', { chargeCertain: false });
  }

  async getStatus() {
    throw new ProviderError('definite_failure', 'PROVIDER_UNAVAILABLE', { chargeCertain: false });
  }

  async downloadOutput() {
    throw new ProviderError('definite_failure', 'PROVIDER_UNAVAILABLE', { chargeCertain: false });
  }
}
