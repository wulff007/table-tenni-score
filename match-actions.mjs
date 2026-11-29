import { readScore } from './score.mjs';

export function validMatch(match) {
  return Boolean(match && [1, 3, 5, 7].includes(match.bestOf) &&
    [11, 21].includes(match.pointsToWin ?? 11) && [0, 1].includes(match.firstServer) &&
    Array.isArray(match.names) && match.names.length === 2 &&
    match.names.every((name) => typeof name === 'string' && name.trim().length > 0 && name.length <= 28) &&
    Array.isArray(match.rallies) && match.rallies.length <= 10000 &&
    match.rallies.every((point) => point === 0 || point === 1) &&
    typeof match.nextGame === 'boolean' &&
    (match.gameServers === undefined || (Array.isArray(match.gameServers) &&
      match.gameServers.length <= 7 && match.gameServers.every((server) => server === 0 || server === 1))));
}

export function canUndoServe(match, score = readScore(match)) {
  return !score.gameOver && score.points.every((points) => points === 0) && score.server !== null &&
    match.gameServers !== undefined;
}

export function applyAction(current, action) {
  const match = structuredClone(current);
  const score = readScore(match);
  switch (action.type) {
    case 'point':
      if (score.gameOver || score.game !== action.game || score.server === null ||
        ![0, 1].includes(action.player) || match.rallies.length >= 10000) return null;
      match.started = true;
      match.rallies.push(action.player);
      match.nextGame = false;
      break;
    case 'serve':
      if (score.gameOver || score.server !== null || score.game !== action.game ||
        ![0, 1].includes(action.player)) return null;
      match.started = true;
      match.gameServers[score.game - 1] = action.player;
      break;
    case 'undo':
      if (canUndoServe(match, score)) {
        match.gameServers.pop();
      } else {
        if (!match.rallies.length) return null;
        match.rallies.pop();
        match.nextGame = match.gameServers !== undefined && score.game > 1 &&
          score.points[0] + score.points[1] === 1;
      }
      break;
    case 'next':
      if (!score.gameOver || score.winner >= 0) return null;
      match.nextGame = true;
      break;
    case 'start':
      if (!validMatch(action.match) || action.match.rallies.length ||
        (action.match.gameServers && action.match.gameServers.length)) return null;
      return {
        names: [...action.match.names], bestOf: action.match.bestOf,
        pointsToWin: action.match.pointsToWin ?? 11, firstServer: action.match.firstServer,
        gameServers: action.match.gameServers ? [] : undefined,
        rallies: [], nextGame: false, started: true,
      };
    default:
      return null;
  }
  if (readScore(match).winner >= 0) {
    match.finishedAt ??= new Date().toISOString();
  } else {
    delete match.finishedAt;
  }
  return match;
}
