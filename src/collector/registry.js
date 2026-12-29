import { assertActiveSource } from './eligibility.js';

const collectors = new Map();

export const registerCollector = ({ source, collect, collectForAccount, collectForUser }) => {
  assertActiveSource(source);
  if (!source || (typeof collect !== 'function' && typeof collectForAccount !== 'function' && typeof collectForUser !== 'function')) {
    throw new Error('Collector registration requires a source and a collect, collectForAccount, or collectForUser function');
  }
  if (collectors.has(source)) {
    throw new Error(`Collector for source "${source}" already registered`);
  }
  collectors.set(source, { collect, collectForAccount, collectForUser });
};

export const listCollectors = () => [...collectors.entries()].map(([source, obj]) => ({ source, ...obj }));
