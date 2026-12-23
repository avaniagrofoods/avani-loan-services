const { MemoryStore } = require('express-rate-limit');

const managedStores = new Set();

function createManagedStore() {
  const store = new MemoryStore();
  managedStores.add(store);
  return store;
}

async function shutdownAllRateLimitStores() {
  const errors = [];
  for (const store of managedStores) {
    try {
      if (typeof store.shutdown === 'function') {
        await store.shutdown();
      }
    } catch (err) {
      errors.push(err);
    }
  }
  managedStores.clear();
  if (errors.length > 0) {
    const agg = new Error(`Rate-limit store shutdown errors: ${errors.map((e) => e.message).join('; ')}`);
    agg.errors = errors;
    throw agg;
  }
}

module.exports = {
  createManagedStore,
  shutdownAllRateLimitStores,
  getManagedStoreCount: () => managedStores.size
};
