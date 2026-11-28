'use strict';

const { FetcharyValidationError } = require('../errors');
const TERMINAL = new Set(['cancelled', 'completed', 'failed']);
const TRANSITIONS = Object.freeze({
  created: ['running', 'cancelled'], running: ['pausing', 'cancelling', 'completed', 'failed'],
  pausing: ['paused', 'cancelling', 'completed', 'failed'], paused: ['running', 'cancelling', 'failed'],
  cancelling: ['cancelled', 'failed'], cancelled: [], completed: [], failed: [],
});
function validateTransition(current, next) {
  if (!TRANSITIONS[current]?.includes(next)) throw new FetcharyValidationError(`job cannot transition from ${current} to ${next}`);
}
module.exports = { TERMINAL, validateTransition };
