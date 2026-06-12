const express = require("express");
const axios = require("axios");

const { getCachedData, setCachedData } = require("../utils/cache");

const router = express.Router();

const API_BASE_URL = "https://api.football-data.org/v4";
const COMPETITION_CODE = "WC";

const footballApi = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    "X-Auth-Token": process.env.FOOTBALL_API_KEY,
  },
});

async function fetchWithCache(cacheKey, apiPath) {
  const cachedData = getCachedData(cacheKey);

  if (cachedData) {
    return cachedData;
  }

  const response = await footballApi.get(apiPath);
  setCachedData(cacheKey, response.data);

  return response.data;
}

router.get("/matches", async (_req, res) => {
  try {
    const data = await fetchWithCache(
      "wc-matches",
      `/competitions/${COMPETITION_CODE}/matches`
    );

    res.json(data);
  } catch (_error) {
    res.status(500).json({ error: "Failed to fetch data" });
  }
});

router.get("/standings", async (_req, res) => {
  try {
    const data = await fetchWithCache(
      "wc-standings",
      `/competitions/${COMPETITION_CODE}/standings`
    );

    res.json(data);
  } catch (_error) {
    res.status(500).json({ error: "Failed to fetch data" });
  }
});

module.exports = router;
