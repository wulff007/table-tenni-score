import { readScore } from './score.mjs';
import { applyAction, canUndoServe as matchCanUndoServe } from './match-actions.mjs';
import { LanRoom } from './lan-room.mjs';
import { setupLanUI } from './lan-ui.mjs';

const STORAGE_KEY = 'mattik-table-tennis-score:v1';
const defaultNames = ['Игрок 1', 'Игрок 2'];
const dateFormat = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' });
const byId = (id) => document.getElementById(id);
const players = [...document.querySelectorAll('[data-player]')];
const dialog = byId('setup');
const settings = byId('settings');
const pageHeader = byId('page-header');
const matchActions = byId('match-actions');
const newMatch = byId('new-match');
const keepScreenOn = byId('keep-screen-on');
const matchScore = byId('match-score');
const scoreLeft = document.createElement('span');
const scoreRight = document.createElement('span');
scoreLeft.className = 'score-left';
scoreRight.className = 'score-right';
matchScore.append(scoreLeft, ' : ', scoreRight);
const freshMatch = () => ({ names: defaultNames, bestOf: 5, pointsToWin: 11, firstServer: 0, rallies: [], nextGame: false });

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved) {
      const { history, ...match } = saved;
      return {
        history: Array.isArray(history) ? history : [],
        match: (match.pointsToWin === undefined || [11, 21].includes(match.pointsToWin)) &&
          (match.gameServers === undefined || (Array.isArray(match.gameServers) &&
            match.gameServers.every((server) => server === 0 || server === 1))) &&
          [1, 3, 5, 7].includes(match.bestOf) && [0, 1].includes(match.firstServer) &&
          Array.isArray(match.names) && match.names.length === 2 &&
          match.names.every((name) => typeof name === 'string' && name.length > 0 && name.length <= 28) &&
          Array.isArray(match.rallies) && match.rallies.every((point) => point === 0 || point === 1) &&
          typeof match.nextGame === 'boolean' ? match : freshMatch(),
      };
    }
  } catch {
    byId('storage-error').hidden = false;
  }
  return { match: freshMatch(), history: [] };
}

let { match, history } = loadState();
let score = readScore(match);
let connectionStatus = { role: 'solo', writable: true, connected: false, count: 0, message: '' };
const room = new LanRoom({
  onState(state) {
    const changedMatch = match.sharedMatchId !== state.matchId;
    const localPause = changedMatch ? false : match.paused;
    if (changedMatch && (match.sharedMatchId || room.role === 'guest') && score.winner >= 0) {
      history.unshift(currentResult());
    }
    match = { ...state.match, sharedMatchId: state.matchId, paused: localPause };
    update();
    renderHistory();
  },
  onStatus(status) {
    connectionStatus = status;
    renderConnection();
  },
});
setupLanUI(room, () => match);
let screenLock = null;
let requestingScreenLock = false;
let screenLockRetry;

function isMatchInProgress() {
  return score.winner < 0 && !match.paused &&
    (match.started === true || match.rallies.length > 0 || Boolean(match.gameServers?.length));
}

function shouldKeepScreenOn() {
  return document.visibilityState === 'visible' && isMatchInProgress();
}

async function syncScreenLock(retry = true) {
  if (!navigator.wakeLock) return;

  if (!shouldKeepScreenOn()) {
    clearTimeout(screenLockRetry);
    keepScreenOn.hidden = true;
    const lock = screenLock;
    screenLock = null;
    if (lock && !lock.released) await lock.release().catch(() => {});
    return;
  }
  if (requestingScreenLock || (screenLock && !screenLock.released)) return;

  clearTimeout(screenLockRetry);
  requestingScreenLock = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    if (!shouldKeepScreenOn()) {
      await lock.release();
      return;
    }
    if (lock.released) throw new Error('Screen lock already released');
    screenLock = lock;
    keepScreenOn.hidden = true;
    lock.addEventListener('release', () => {
      if (screenLock !== lock) return;
      screenLock = null;
      keepScreenOn.hidden = !shouldKeepScreenOn();
    }, { once: true });
  } catch {
    if (shouldKeepScreenOn()) {
      if (retry) {
        screenLockRetry = setTimeout(() => void syncScreenLock(false), 500);
      } else {
        keepScreenOn.hidden = false;
      }
    }
  } finally {
    requestingScreenLock = false;
  }
}

document.addEventListener('visibilitychange', () => void syncScreenLock());
window.addEventListener('pageshow', () => void syncScreenLock());
window.addEventListener('focus', () => void syncScreenLock());
keepScreenOn.addEventListener('click', () => void syncScreenLock(false));

function currentResult() {
  const { winner, wins, games } = score;
  return { names: match.names, winner, wins, games, finishedAt: match.finishedAt };
}

function renderHistory() {
  const results = score.winner < 0 ? history : [currentResult(), ...history];
  byId('history-count').textContent = results.length;
  byId('history-empty').hidden = results.length > 0;
  byId('history-list').replaceChildren(...results.map(({ names, winner, wins, games, finishedAt }) => {
    const entry = document.createElement('li');
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const heading = document.createElement('span');
    heading.className = 'history-players';
    heading.textContent = names.join(' — ');
    const total = document.createElement('strong');
    total.textContent = wins.join(' : ');
    summary.append(heading, total);

    const outcome = document.createElement('p');
    outcome.textContent = `Победитель · ${names[winner]}`;
    const date = new Date(finishedAt);
    if (!Number.isNaN(date.getTime())) {
      const time = document.createElement('time');
      time.dateTime = date.toISOString();
      time.textContent = dateFormat.format(date);
      outcome.append(' · ', time);
    }
    const gamesList = document.createElement('ol');
    games.forEach((points, index) => {
      const row = document.createElement('li');
      row.textContent = `${index + 1}-я партия · ${points.join(' : ')}`;
      gamesList.append(row);
    });
    details.append(summary, outcome, gamesList);
    entry.append(details);
    return entry;
  }));
}

function update() {
  const wasFinished = score.winner >= 0;
  score = readScore(match);
  const finished = score.winner >= 0;
  if (finished) {
    match.finishedAt ??= new Date().toISOString();
  } else {
    delete match.finishedAt;
  }

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...match, history }));
    byId('storage-error').hidden = true;
  } catch {
    byId('storage-error').hidden = false;
  }
  render();
  if (wasFinished !== finished) renderHistory();
}

window.addEventListener('storage', (event) => {
  if (event.key !== STORAGE_KEY || room.role !== 'solo') return;
  ({ match, history } = loadState());
  score = readScore(match);
  render();
  renderHistory();
});

function render() {
  const { games, wins, gameOver, winner, game, points, server } = score;
  const finished = winner >= 0;
  const inProgress = isMatchInProgress();
  document.body.classList.toggle('playing', inProgress && !gameOver);
  pageHeader.hidden = inProgress;
  byId('match-history').hidden = inProgress;
  const newMatchContainer = inProgress ? matchActions : pageHeader;
  if (newMatch.parentElement !== newMatchContainer) newMatchContainer.append(newMatch);
  byId('live-match').hidden = finished || match.paused === true;
  byId('exit-match').hidden = !inProgress;
  byId('resume-match').hidden = finished || match.paused !== true;
  matchActions.hidden = match.paused === true;
  const result = byId('result');
  result.hidden = !finished;
  if (finished) {
    result.dataset.winner = winner;
    byId('winner-name').textContent = match.names[winner];
  }
  const decidingServe = !gameOver && server === null;
  const format = match.bestOf === 1 ? 'Одна партия' : `До ${Math.ceil(match.bestOf / 2)} побед`;
  byId('game-label').textContent = `Партия ${game}`;
  byId('match-format').textContent = `${format} · До ${match.pointsToWin ?? 11} очков`;
  scoreLeft.textContent = wins[0];
  scoreRight.textContent = wins[1];
  matchScore.setAttribute('aria-label', `Партии: ${match.names[0]} — ${wins[0]}, ${match.names[1]} — ${wins[1]}`);
  byId('next-game').hidden = !gameOver || finished;
  byId('court').classList.toggle('between-games', gameOver && !finished);
  byId('undo').disabled = match.rallies.length === 0 && !canUndoServe();
  byId('undo-label').textContent = canUndoServe() ? 'Отменить выбор подачи' : 'Отменить очко';

  players.forEach((button, index) => {
    const serving = !gameOver && server === index;
    button.querySelector('.name').textContent = match.names[index];
    const number = button.querySelector('.points');
    number.textContent = decidingServe ? 'Выбрать' : points[index];
    number.classList.toggle('pick-server', decidingServe);
    button.querySelector('.serve').classList.toggle('visible', serving);
    button.classList.toggle('serving', serving);
    const label = decidingServe ? `${match.names[index]} подаёт первым`
      : `${match.names[index]}, ${points[index]}${serving ? ', подача' : ''}${gameOver ? '' : '. Добавить очко'}`;
    button.setAttribute('aria-label', label);
    button.disabled = gameOver;
  });

  let status = gameOver ? 'Партия завершена' : `Подаёт ${match.names[server]}`;
  if (decidingServe) status = 'Розыгрыш подачи. Выберите победителя.';
  const changeEndsAt = Math.floor((match.pointsToWin ?? 11) / 2);
  const lastScorer = match.rallies.at(-1);
  if (!gameOver && score.deciding && points[lastScorer] === changeEndsAt &&
    points[1 - lastScorer] < changeEndsAt) {
    status = `Смена сторон · ${status}`;
  }
  byId('match-status').textContent = status;

  const table = byId('game-results');
  table.hidden = games.length === 0;
  const headers = table.tHead.rows[0].cells;
  headers[1].textContent = match.names[0];
  headers[2].textContent = match.names[1];
  byId('games').replaceChildren(...games.map((points, index) => {
    const row = document.createElement('tr');
    const gameNumber = document.createElement('th');
    gameNumber.scope = 'row';
    gameNumber.textContent = index + 1;
    row.append(gameNumber);
    row.insertCell().textContent = points[0];
    row.insertCell().textContent = points[1];
    return row;
  }));
  byId('empty').hidden = games.length > 0;
  renderConnection();
  void syncScreenLock();
}

function canUndoServe() {
  return matchCanUndoServe(match, score);
}

function renderConnection() {
  const { role, writable, count, message } = connectionStatus;
  const shared = role !== 'solo';
  byId('lan-status').textContent = message || (shared
    ? (writable ? (role === 'host' ? `Общая игра · устройств ${count + 1}` : 'Общая игра · подключено')
      : 'Ожидаем связь · откройте «Подключение»')
    : '');
  byId('lan-open').textContent = shared ? 'Подключение' : 'Играть вместе';
  byId('lan-host').hidden = role === 'guest';
  players.forEach((button) => { button.disabled = score.gameOver || !writable; });
  byId('undo').disabled = !writable || (match.rallies.length === 0 && !canUndoServe());
  byId('next-game').disabled = !writable;
  newMatch.disabled = !writable;
  byId('reset-statistics').disabled = shared;
}

function dispatchAction(action) {
  if (room.role !== 'solo') return room.submit(action);
  const next = applyAction(match, action);
  if (!next) return false;
  delete next.sharedMatchId;
  if (action.type === 'start' && score.winner >= 0) history.unshift(currentResult());
  match = next;
  update();
  return true;
}

byId('exit-match').addEventListener('click', () => {
  match.paused = true;
  update();
  byId('resume-match').focus();
});
byId('resume-match').addEventListener('click', () => {
  match.paused = false;
  update();
  players[0].focus();
});

players.forEach((button, player) => {
  button.addEventListener('click', () => {
    dispatchAction({ type: score.server === null ? 'serve' : 'point', player, game: score.game });
    if (score.winner >= 0) {
      byId('winner-name').focus();
    } else if (score.gameOver) {
      byId('next-game').focus();
    }
  });
});

byId('undo').addEventListener('click', () => dispatchAction({ type: 'undo' }));
byId('next-game').addEventListener('click', () => {
  if (dispatchAction({ type: 'next' })) players[0].focus();
});

newMatch.addEventListener('click', () => {
  settings.elements.left.value = match.names[0] === defaultNames[0] ? '' : match.names[0];
  settings.elements.right.value = match.names[1] === defaultNames[1] ? '' : match.names[1];
  settings.elements.bestOf.value = match.bestOf;
  settings.elements.pointsToWin.value = match.pointsToWin ?? 11;
  settings.elements.firstServer.value = match.gameServers ? 'rally' : match.firstServer;
  byId('replace-note').hidden = match.rallies.length === 0 || score.winner >= 0;
  dialog.showModal();
});

byId('cancel').addEventListener('click', () => dialog.close());

const resetDialog = byId('reset-dialog');
byId('reset-statistics').addEventListener('click', () => {
  byId('reset-error').hidden = true;
  resetDialog.showModal();
});
byId('cancel-reset').addEventListener('click', () => resetDialog.close());
byId('confirm-reset').addEventListener('click', () => {
  if (room.role !== 'solo') return;
  const resetMatch = { ...freshMatch(), names: [...match.names] };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...resetMatch, history: [] }));
  } catch {
    byId('reset-error').hidden = false;
    return;
  }
  match = resetMatch;
  history = [];
  score = readScore(match);
  render();
  renderHistory();
  resetDialog.close();
  newMatch.focus();
});


settings.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = new FormData(settings);
  const firstServer = form.get('firstServer');
  const nextMatch = {
    ...freshMatch(),
    started: true,
    names: [form.get('left').trim() || defaultNames[0], form.get('right').trim() || defaultNames[1]],
    bestOf: Number(form.get('bestOf')),
    pointsToWin: Number(form.get('pointsToWin')),
    firstServer: firstServer === 'rally' ? 0 : Number(firstServer),
    gameServers: firstServer === 'rally' ? [] : undefined,
  };
  if (!dispatchAction({ type: 'start', match: nextMatch })) return;
  dialog.close();
  players[0].focus();
});

render();
renderHistory();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch((error) => {
    console.warn('Не удалось включить офлайн-режим', error);
  });
}
