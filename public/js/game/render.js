// M9: draws one `state` message on the canvas exactly as received
// (interpolation comes in P4). Flat colours, nothing flashing.
import {
  BALL_RADIUS,
  FIELD_H,
  FIELD_W,
  GROUND_Y,
  NET_HEIGHT,
  NET_WIDTH,
  PLAYER_RADIUS,
} from '../shared/constants.js';

export const COLORS = Object.freeze({
  sky: '#bfe3f5',
  sand: '#ead7a4',
  net: '#ffffff',
  ball: '#ffffff',
  ballEdge: '#7a8a99',
  left: '#e4572e',
  right: '#2e6fd8',
  text: '#1d2a36',
  overlay: 'rgba(255, 255, 255, 0.8)',
});

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

function circle(ctx, x, y, r, fill) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

function drawCourt(ctx) {
  ctx.fillStyle = COLORS.sky;
  ctx.fillRect(0, 0, FIELD_W, GROUND_Y);
  ctx.fillStyle = COLORS.sand;
  ctx.fillRect(0, GROUND_Y, FIELD_W, FIELD_H - GROUND_Y);
  ctx.fillStyle = COLORS.net;
  ctx.fillRect(FIELD_W / 2 - NET_WIDTH / 2, GROUND_Y - NET_HEIGHT, NET_WIDTH, NET_HEIGHT);
}

function drawBlob(ctx, p, side, isYou) {
  circle(ctx, p.x, p.y, PLAYER_RADIUS, COLORS[side]);
  // one eye looking at the net
  const dir = side === 'left' ? 1 : -1;
  const ex = p.x + dir * PLAYER_RADIUS * 0.45;
  const ey = p.y - PLAYER_RADIUS * 0.35;
  circle(ctx, ex, ey, 8, '#ffffff');
  circle(ctx, ex + dir * 3, ey, 4, COLORS.text);
  if (isYou) {
    ctx.fillStyle = COLORS.text;
    ctx.font = `600 14px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('You', p.x, p.y - PLAYER_RADIUS - 6);
  }
}

function drawBall(ctx, b) {
  circle(ctx, b.x, b.y, BALL_RADIUS, COLORS.ballEdge);
  circle(ctx, b.x, b.y, BALL_RADIUS - 2, COLORS.ball);
}

function drawScore(ctx, score, side, opponent) {
  ctx.textBaseline = 'top';
  ctx.font = `700 36px ${FONT}`;
  ctx.textAlign = 'right';
  ctx.fillStyle = COLORS.left;
  ctx.fillText(String(score.left), FIELD_W / 2 - 20, 14);
  ctx.textAlign = 'left';
  ctx.fillStyle = COLORS.right;
  ctx.fillText(String(score.right), FIELD_W / 2 + 20, 14);
  ctx.textAlign = 'center';
  ctx.fillStyle = COLORS.text;
  ctx.fillText(':', FIELD_W / 2, 12);
  if (side) {
    ctx.font = `500 13px ${FONT}`;
    const x = side === 'left' ? FIELD_W / 2 - 40 : FIELD_W / 2 + 40;
    ctx.fillText('you', x, 54);
    if (opponent) {
      const ox = side === 'left' ? FIELD_W / 2 + 40 : FIELD_W / 2 - 40;
      ctx.fillText(opponent, ox, 54); // fillText never parses HTML
    }
  }
}

function drawPing(ctx, ping) {
  if (ping === null || ping === undefined) return;
  ctx.fillStyle = COLORS.text;
  ctx.font = `500 13px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(`${ping} ms`, 10, 10);
}

function drawOverlay(ctx, lines) {
  if (lines.length === 0) return;
  const h = 40 + lines.length * 34;
  const y = (GROUND_Y - h) / 2 + 30;
  ctx.fillStyle = COLORS.overlay;
  ctx.fillRect(FIELD_W / 2 - 230, y, 460, h);
  ctx.fillStyle = COLORS.text;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((line, i) => {
    ctx.font = i === 0 ? `700 26px ${FONT}` : `500 17px ${FONT}`;
    ctx.fillText(line, FIELD_W / 2, y + 36 + i * 34);
  });
}

const OPPONENT_AWAY = 'Opponent disconnected (no pauses left)';
const FAULT_TEXT = { touches: 'Too many touches', held: 'Ball held too long' };

// Text to show over the court for the current phase.
export function overlayLines(state, view) {
  if (view.message) return [view.message, ...(view.subMessage ? [view.subMessage] : [])];
  if (view.reconnecting || view.stale) return ['Reconnecting...'];
  // No Enter prompt until the opponent is seated (Enter does nothing then).
  if (!view.side || state?.phase === 'waiting_opponent') return ['Waiting for opponent…'];
  if (!state) return ['Connecting...'];
  switch (state.phase) {
    case 'waiting_ready':
      return view.readySent
        ? ['Ready!', 'Waiting for the other player...']
        : ['Press Enter when ready', 'Move: A / D or arrows. Jump: W, Up or Space'];
    case 'paused': {
      const left = Math.max(0, Math.ceil(((view.pausedUntil ?? 0) - view.now) / 1000));
      return ['Opponent disconnected', `Waiting for opponent (${left} s)`];
    }
    case 'countdown': {
      const left = Math.max(1, Math.ceil((view.countdownEndsAt - view.now) / 1000));
      return view.opponentAway ? [String(left), OPPONENT_AWAY] : [String(left)];
    }
    case 'point_pause': {
      // The point was a rally fault (workflow.md 3.7), not the sand.
      const fault = FAULT_TEXT[state.fault];
      if (fault) return view.opponentAway ? [fault, OPPONENT_AWAY] : [fault];
      return view.opponentAway ? [OPPONENT_AWAY] : [];
    }
    case 'playing':
      return view.opponentAway ? [OPPONENT_AWAY] : [];
    case 'ended': {
      const won = view.matchEnd && view.side && view.matchEnd.winner === view.side;
      return [won ? 'You win!' : 'You lose', `${state.score.left} : ${state.score.right}`];
    }
    default:
      return [];
  }
}

// view: { side, opponent, readySent, countdownEndsAt, pausedUntil, opponentAway, reconnecting,
//         stale, ping, now, matchEnd, message, subMessage }
export function render(ctx, state, view = {}) {
  ctx.clearRect(0, 0, FIELD_W, FIELD_H);
  drawCourt(ctx);
  if (state) {
    drawBlob(ctx, state.left, 'left', view.side === 'left');
    drawBlob(ctx, state.right, 'right', view.side === 'right');
    drawBall(ctx, state.ball);
    drawScore(ctx, state.score, view.side, view.opponent);
  }
  drawPing(ctx, view.ping);
  drawOverlay(ctx, overlayLines(state, view));
}
