const fs = require("fs");
const path = require("path");

const TEAMS_FILE_PATH = path.join(__dirname, "../data/teams.json");
const HISTORY_FILE_PATH = path.join(__dirname, "../data/history.json");

function loadJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf-8"));
}

function calculateFormScore(form) {
  if (!form || !Array.isArray(form) || form.length === 0) {
    return 0.5;
  }
  const points = form.reduce((sum, match) => {
    if (match === "W") return sum + 3;
    if (match === "D") return sum + 1;
    return sum;
  }, 0);
  const maxPoints = form.length * 3;
  return points / maxPoints;
}

function getH2hScores(teamA, teamB, history) {
  const key1 = `${teamA}_${teamB}`;
  const key2 = `${teamB}_${teamA}`;

  if (history[key1]) {
    const h2h = history[key1];
    const total = h2h.teamA_wins + h2h.teamB_wins + h2h.draws;
    if (total > 0) {
      return {
        h2hA: h2h.teamA_wins / total,
        h2hB: h2h.teamB_wins / total,
        h2hDraw: h2h.draws / total,
      };
    }
  } else if (history[key2]) {
    const h2h = history[key2];
    const total = h2h.teamA_wins + h2h.teamB_wins + h2h.draws;
    if (total > 0) {
      return {
        h2hA: h2h.teamB_wins / total,
        h2hB: h2h.teamA_wins / total,
        h2hDraw: h2h.draws / total,
      };
    }
  }

  // Default if no head-to-head records exist
  return {
    h2hA: 0.4,
    h2hB: 0.4,
    h2hDraw: 0.2,
  };
}

function normalizeGoalScore(diff) {
  // Diff realistically spans from -3.0 to 3.0. Map to 0 to 1.
  const minDiff = -3.0;
  const maxDiff = 3.0;
  const normalized = (diff - minDiff) / (maxDiff - minDiff);
  return Math.max(0, Math.min(1, normalized));
}

function predictMatch(teamACode, teamBCode) {
  const teams = loadJson(TEAMS_FILE_PATH);
  const history = loadJson(HISTORY_FILE_PATH);

  const teamA = teams[teamACode];
  const teamB = teams[teamBCode];

  if (!teamA || !teamB) {
    throw new Error("Invalid team codes");
  }

  // 1. formScore (weight 40%)
  const formScoreA = calculateFormScore(teamA.form);
  const formScoreB = calculateFormScore(teamB.form);

  // 2. h2hScore (weight 30%)
  const { h2hA, h2hB, h2hDraw } = getH2hScores(teamACode, teamBCode, history);

  // 3. goalScore (weight 20%)
  const goalDiffA = teamA.avgGoalsScored - teamB.avgGoalsConceded;
  const goalDiffB = teamB.avgGoalsScored - teamA.avgGoalsConceded;
  const goalScoreA = normalizeGoalScore(goalDiffA);
  const goalScoreB = normalizeGoalScore(goalDiffB);

  // 4. strengthScore (weight 10%)
  const strengthScoreA = teamA.strength / 100;
  const strengthScoreB = teamB.strength / 100;

  // Weighted formulas for raw strength estimation
  const rawA = 0.4 * formScoreA + 0.3 * h2hA + 0.2 * goalScoreA + 0.1 * strengthScoreA;
  const rawB = 0.4 * formScoreB + 0.3 * h2hB + 0.2 * goalScoreB + 0.1 * strengthScoreB;
  
  // Draw raw score incorporates head-to-head draw history and a baseline of 0.23
  const rawDraw = 0.3 * h2hDraw + 0.7 * 0.23;

  const totalRaw = rawA + rawB + rawDraw;

  // Convert to percentages
  const probA = rawA / totalRaw;
  const probB = rawB / totalRaw;
  const probDraw = rawDraw / totalRaw;

  let roundA = Math.round(probA * 100);
  let roundB = Math.round(probB * 100);
  let roundDraw = Math.round(probDraw * 100);

  const sum = roundA + roundB + roundDraw;
  if (sum !== 100) {
    const diff = 100 - sum;
    if (roundA >= roundB && roundA >= roundDraw) {
      roundA += diff;
    } else if (roundB >= roundA && roundB >= roundDraw) {
      roundB += diff;
    } else {
      roundDraw += diff;
    }
  }

  return {
    teamA_win: roundA,
    draw: roundDraw,
    teamB_win: roundB,
  };
}

module.exports = {
  predictMatch,
};
