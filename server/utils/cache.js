const cache = new Map();
const CACHE_TTL_MS = 30 * 1000;

function getCachedData(key) {
  const cachedItem = cache.get(key);

  if (!cachedItem) {
    return null;
  }

  const isFresh = Date.now() - cachedItem.timestamp < CACHE_TTL_MS;

  if (!isFresh) {
    cache.delete(key);
    return null;
  }

  return cachedItem.data;
}

function setCachedData(key, data) {
  cache.set(key, {
    data,
    timestamp: Date.now(),
  });
}

module.exports = {
  getCachedData,
  setCachedData,
};
