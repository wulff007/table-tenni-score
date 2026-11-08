export function readScore({ bestOf, firstServer, rallies, pointsToWin = 11, gameServers, nextGame = false }) {
  const games = [];
  const wins = [0, 0];
  const target = Math.ceil(bestOf / 2);
  let points = [0, 0];
  let gameOver = false;

  for (const player of rallies) {
    if (wins.includes(target)) break;
    if (gameOver) {
      points = [0, 0];
      gameOver = false;
    }
    points[player]++;
    if (points[player] >= pointsToWin && points[player] - points[1 - player] >= 2) {
      games.push(points);
      wins[player]++;
      gameOver = true;
    }
  }

  const winner = wins.indexOf(target);
  if (gameOver && nextGame && winner < 0) {
    points = [0, 0];
    gameOver = false;
  }
  const game = games.length + Number(!gameOver);
  const total = points[0] + points[1];
  const turnSize = pointsToWin === 21 ? 5 : 2;
  const deuce = 2 * (pointsToWin - 1);
  const serviceChanges = Math.floor(Math.min(total, deuce) / turnSize) + Math.max(total - deuce, 0);
  const startingServer = gameServers ? gameServers[game - 1] : (firstServer + game - 1) % 2;
  const server = startingServer === undefined ? null : (startingServer + serviceChanges) % 2;
  const deciding = wins.every((count) => count === target - 1);

  return { games, wins, points, gameOver, winner, game, server, deciding };
}
