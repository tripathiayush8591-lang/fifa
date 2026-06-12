const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");
const axios = require("axios");
require("dotenv").config();

const scoresRouter = require("./routes/scores");
const { predictMatch } = require("./utils/predictor");

const app = express();
const PORT = process.env.PORT || 5000;

app.use(
  cors({
    origin: "http://localhost:3000",
  })
);
app.use(express.json());

app.use("/api/scores", scoresRouter);

// POST prediction route powered by Gemini 2.5 Flash
app.post("/api/predict", async (req, res) => {
  const { teamA, teamB, teamACode, teamACodes, teamBCode } = req.body;
  const codeA = (teamACode || teamACodes || "").toUpperCase();
  const codeB = (teamBCode || "").toUpperCase();

  if (!codeA || !codeB) {
    return res.status(400).json({ error: "Both team codes (teamACode/teamACodes and teamBCode) are required in the request body" });
  }

  if (!process.env.GEMINI_API_KEY) {
    return res.status(500).json({ error: "Gemini API key is not configured on the server" });
  }

  try {
    // 1. Load local historical database
    let localTeams = {};
    let localHistory = {};
    try {
      localTeams = JSON.parse(fs.readFileSync(path.join(__dirname, "data/teams.json"), "utf-8"));
      localHistory = JSON.parse(fs.readFileSync(path.join(__dirname, "data/history.json"), "utf-8"));
    } catch (err) {
      console.warn("Failed to load local teams/history data structures", err.message);
    }

    const statsA = localTeams[codeA];
    const statsB = localTeams[codeB];
    const nameA = statsA ? statsA.name : (teamA || codeA);
    const nameB = statsB ? statsB.name : (teamB || codeB);

    // Get local H2H records
    const h2hKey1 = `${codeA}_${codeB}`;
    const h2hKey2 = `${codeB}_${codeA}`;
    let h2hText = "No direct head-to-head records found in the database.";
    if (localHistory[h2hKey1]) {
      const rec = localHistory[h2hKey1];
      h2hText = `${nameA} Wins: ${rec.teamA_wins}, ${nameB} Wins: ${rec.teamB_wins}, Draws: ${rec.draws}`;
    } else if (localHistory[h2hKey2]) {
      const rec = localHistory[h2hKey2];
      h2hText = `${nameA} Wins: ${rec.teamB_wins}, ${nameB} Wins: ${rec.teamA_wins}, Draws: ${rec.draws}`;
    }

    // 2. Fetch recent matches from FIFA / football-data.org API
    const headers = {
      "X-Auth-Token": process.env.FIFA_API_KEY || process.env.FOOTBALL_API_KEY
    };

    let recentMatchesA = [];
    let recentMatchesB = [];

    if (headers["X-Auth-Token"]) {
      try {
        // Resolve team IDs using standings endpoint
        const standingsRes = await axios.get("https://api.football-data.org/v4/competitions/WC/standings", { headers });
        const standings = standingsRes.data.standings || [];
        const tlaToIdMap = {};
        for (const group of standings) {
          if (group.table) {
            for (const row of group.table) {
              if (row.team && row.team.tla) {
                tlaToIdMap[row.team.tla.toUpperCase()] = row.team.id;
              }
            }
          }
        }

        const idA = tlaToIdMap[codeA];
        const idB = tlaToIdMap[codeB];

        // Fetch recent match history helper
        const fetchTeamMatches = async (teamCode, teamId) => {
          try {
            if (teamId) {
              const res = await axios.get(`https://api.football-data.org/v4/teams/${teamId}/matches?status=FINISHED`, { headers });
              return (res.data.matches || [])
                .sort((a, b) => new Date(b.utcDate) - new Date(a.utcDate))
                .slice(0, 5)
                .map(m => ({
                  competition: m.competition.name,
                  date: m.utcDate,
                  homeTeam: m.homeTeam.name,
                  awayTeam: m.awayTeam.name,
                  score: `${m.score.fullTime.home} - ${m.score.fullTime.away}`,
                  result: m.score.winner === 'DRAW' ? 'D' : 
                          ((m.homeTeam.id === teamId && m.score.winner === 'HOME_TEAM') || 
                           (m.awayTeam.id === teamId && m.score.winner === 'AWAY_TEAM')) ? 'W' : 'L'
                }));
            }
          } catch (err) {
            console.warn(`Direct fetch failed for team ${teamCode}, using WC filter fallback`, err.message);
          }
          // Fallback to filtering WC matches
          const res = await axios.get("https://api.football-data.org/v4/competitions/WC/matches", { headers });
          return (res.data.matches || [])
            .filter(m => m.status === 'FINISHED' && (m.homeTeam.tla === teamCode || m.awayTeam.tla === teamCode))
            .sort((a, b) => new Date(b.utcDate) - new Date(a.utcDate))
            .slice(0, 5)
            .map(m => {
              const isHome = m.homeTeam.tla === teamCode;
              let result = 'D';
              if (m.score.winner === 'HOME_TEAM') result = isHome ? 'W' : 'L';
              else if (m.score.winner === 'AWAY_TEAM') result = isHome ? 'L' : 'W';
              return {
                competition: 'FIFA World Cup',
                date: m.utcDate,
                homeTeam: m.homeTeam.name,
                awayTeam: m.awayTeam.name,
                score: `${m.score.fullTime.home} - ${m.score.fullTime.away}`,
                result
              };
            });
        };

        recentMatchesA = await fetchTeamMatches(codeA, idA);
        recentMatchesB = await fetchTeamMatches(codeB, idB);
      } catch (err) {
        console.warn("Failed to retrieve live match history from FIFA API, using local mock/fallback stats", err.message);
      }
    }

    // 3. Construct Gemini Prompt
    const prompt = `You are a professional football analyst. Predict the match outcome between ${nameA} (${codeA}) and ${nameB} (${codeB}) for the FIFA World Cup 2026.
Here is the available context:
Team A Rating: ${statsA ? statsA.strength : 'N/A'}
Team B Rating: ${statsB ? statsB.strength : 'N/A'}
Team A Average Goals: Scored ${statsA ? statsA.avgGoalsScored : 'N/A'}, Conceded ${statsA ? statsA.avgGoalsConceded : 'N/A'}
Team B Average Goals: Scored ${statsB ? statsB.avgGoalsScored : 'N/A'}, Conceded ${statsB ? statsB.avgGoalsConceded : 'N/A'}
Team A Recent Form (local): ${statsA ? statsA.form.join(', ') : 'N/A'}
Team B Recent Form (local): ${statsB ? statsB.form.join(', ') : 'N/A'}

Recent live matches for Team A:
${JSON.stringify(recentMatchesA)}

Recent live matches for Team B:
${JSON.stringify(recentMatchesB)}

Historical Head-to-Head:
${h2hText}

Predict the probability of Team A winning, Team B winning, or a draw.
You MUST respond with a single, valid JSON object following this schema exactly:
{
  "teamA_win": number, // integer percentage between 0 and 100
  "teamB_win": number, // integer percentage between 0 and 100
  "draw": number,      // integer percentage between 0 and 100
  "confidence": "low" | "medium" | "high", // estimation of predictability
  "reasoning": [string, string, string] // exactly 3 analytical bullet points explaining your prediction based on form, stats, and historical head-to-head. Keep them concise and insightful.
}

Crucial: The sum of teamA_win, teamB_win, and draw MUST be exactly 100. Do not include markdown formatting (like \`\`\`json), HTML, or any extra text outside of the JSON structure.`;

    // 4. Call Gemini 2.5 Flash via REST
    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`;
    const geminiRes = await axios.post(geminiUrl, {
      contents: [
        {
          parts: [
            {
              text: prompt
            }
          ]
        }
      ],
      generationConfig: {
        responseMimeType: "application/json"
      }
    });

    let responseText = geminiRes.data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    // Clean JSON markdown formatting if present
    responseText = responseText.replace(/```json/g, "").replace(/```/g, "").trim();
    
    const prediction = JSON.parse(responseText);

    // Normalize probabilities to sum to exactly 100
    let winA = parseInt(prediction.teamA_win) || 0;
    let winB = parseInt(prediction.teamB_win) || 0;
    let draw = parseInt(prediction.draw) || 0;
    const total = winA + winB + draw;

    if (total !== 100 && total > 0) {
      const diff = 100 - total;
      if (winA >= winB && winA >= draw) {
        winA += diff;
      } else if (winB >= winA && winB >= draw) {
        winB += diff;
      } else {
        draw += diff;
      }
    } else if (total === 0) {
      winA = 40;
      winB = 40;
      draw = 20;
    }

    res.json({
      teamA: nameA,
      teamB: nameB,
      prediction: {
        teamA_win: winA,
        teamB_win: winB,
        draw,
        confidence: prediction.confidence || "medium",
        reasoning: prediction.reasoning || ["No reasoning provided."]
      }
    });
  } catch (error) {
    console.error("Prediction error:", error.message);
    res.status(500).json({ error: "Failed to generate prediction" });
  }
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

