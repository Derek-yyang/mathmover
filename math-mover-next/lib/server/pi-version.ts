// Metadata routes must not load the model SDK or initialize a provider.
import manifest from '../../package.json';

export const PI_VERSION = manifest.dependencies['@earendil-works/pi-agent-core'];
