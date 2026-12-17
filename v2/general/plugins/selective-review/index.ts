import { Plugin } from '@opencode/plugin';
import { register } from './guard.mjs';

export default Plugin.define({ id: 'local.selective-review', setup: register });
