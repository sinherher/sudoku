export const ALL_MASK = 0b1111111110; // bits 1..9

export const DIFFICULTY_CONFIG = Object.freeze({
  easy: { minClues: 38, maxClues: 42, targetClues: 40 },
  medium: { minClues: 31, maxClues: 34, targetClues: 32 },
  hard: { minClues: 26, maxClues: 29, targetClues: 27 },
  expert: { minClues: 22, maxClues: 25, targetClues: 24 },
});

const ROW = new Uint8Array(81);
const COL = new Uint8Array(81);
const BOX = new Uint8Array(81);
const POPCOUNT = new Uint8Array(1024);

for (let i = 0; i < 81; i++) {
  const r = Math.floor(i / 9);
  const c = i % 9;
  ROW[i] = r;
  COL[i] = c;
  BOX[i] = Math.floor(r / 3) * 3 + Math.floor(c / 3);
}

for (let m = 1; m < 1024; m++) {
  POPCOUNT[m] = POPCOUNT[m >> 1] + (m & 1);
}

/**
 * Precomputed peer indices (20 unique cells sharing row, column, or 3x3 box) for each cell 0..80.
 */
export const PEERS = Array.from({ length: 81 }, (_, cell) => {
  const r = ROW[cell];
  const c = COL[cell];
  const b = BOX[cell];
  const peers = [];
  for (let i = 0; i < 81; i++) {
    if (i !== cell && (ROW[i] === r || COL[i] === c || BOX[i] === b)) {
      peers.push(i);
    }
  }
  return Object.freeze(peers);
});

export function getPeers(cell) {
  if (!Number.isInteger(cell) || cell < 0 || cell >= 81) {
    throw new RangeError(`Invalid cell index: ${cell}`);
  }
  return PEERS[cell];
}

function buildMasks(grid) {
  const rowMask = new Uint16Array(9);
  const colMask = new Uint16Array(9);
  const boxMask = new Uint16Array(9);
  const empties = [];

  for (let i = 0; i < 81; i++) {
    const val = grid[i];
    if (!Number.isInteger(val) || val < 0 || val > 9) {
      return null;
    }
    if (val === 0) {
      empties.push(i);
      continue;
    }
    const bit = 1 << val;
    const r = ROW[i];
    const c = COL[i];
    const b = BOX[i];
    if ((rowMask[r] & bit) || (colMask[c] & bit) || (boxMask[b] & bit)) {
      return null;
    }
    rowMask[r] |= bit;
    colMask[c] |= bit;
    boxMask[b] |= bit;
  }

  return { rowMask, colMask, boxMask, empties };
}

export function isValidGrid(grid) {
  if (!Array.isArray(grid) || grid.length !== 81) {
    return false;
  }
  return buildMasks(grid) !== null;
}

export function countSolutions(grid, limit = 2) {
  if (!Array.isArray(grid) || grid.length !== 81 || limit <= 0) {
    return 0;
  }
  const state = buildMasks(grid);
  if (!state) return 0;

  const { rowMask, colMask, boxMask, empties } = state;
  const numEmpties = empties.length;
  let count = 0;

  function search(depth) {
    if (depth === numEmpties) {
      count++;
      return count >= limit;
    }

    let bestIdx = depth;
    let minCandidates = 10;
    let bestAvail = 0;

    for (let i = depth; i < numEmpties; i++) {
      const cell = empties[i];
      const avail = ALL_MASK & ~(rowMask[ROW[cell]] | colMask[COL[cell]] | boxMask[BOX[cell]]);
      if (avail === 0) {
        return false;
      }
      const pc = POPCOUNT[avail];
      if (pc < minCandidates) {
        minCandidates = pc;
        bestIdx = i;
        bestAvail = avail;
        if (pc === 1) break;
      }
    }

    if (bestIdx !== depth) {
      const tmp = empties[depth];
      empties[depth] = empties[bestIdx];
      empties[bestIdx] = tmp;
    }

    const cell = empties[depth];
    const r = ROW[cell];
    const c = COL[cell];
    const b = BOX[cell];

    for (let d = 1; d <= 9; d++) {
      const bit = 1 << d;
      if ((bestAvail & bit) === 0) continue;

      rowMask[r] |= bit;
      colMask[c] |= bit;
      boxMask[b] |= bit;

      const reachedLimit = search(depth + 1);

      rowMask[r] &= ~bit;
      colMask[c] &= ~bit;
      boxMask[b] &= ~bit;

      if (reachedLimit) {
        if (bestIdx !== depth) {
          const tmp = empties[depth];
          empties[depth] = empties[bestIdx];
          empties[bestIdx] = tmp;
        }
        return true;
      }
    }

    if (bestIdx !== depth) {
      const tmp = empties[depth];
      empties[depth] = empties[bestIdx];
      empties[bestIdx] = tmp;
    }
    return false;
  }

  search(0);
  return count;
}

export function solveSudoku(grid) {
  if (!Array.isArray(grid) || grid.length !== 81) {
    return null;
  }
  const state = buildMasks(grid);
  if (!state) return null;

  const { rowMask, colMask, boxMask, empties } = state;
  const numEmpties = empties.length;
  const working = grid.slice();
  let solution = null;
  let count = 0;

  function search(depth) {
    if (depth === numEmpties) {
      count++;
      if (count === 1) {
        solution = working.slice();
      }
      return count >= 2;
    }

    let bestIdx = depth;
    let minCandidates = 10;
    let bestAvail = 0;

    for (let i = depth; i < numEmpties; i++) {
      const cell = empties[i];
      const avail = ALL_MASK & ~(rowMask[ROW[cell]] | colMask[COL[cell]] | boxMask[BOX[cell]]);
      if (avail === 0) return false;
      const pc = POPCOUNT[avail];
      if (pc < minCandidates) {
        minCandidates = pc;
        bestIdx = i;
        bestAvail = avail;
        if (pc === 1) break;
      }
    }

    if (bestIdx !== depth) {
      const tmp = empties[depth];
      empties[depth] = empties[bestIdx];
      empties[bestIdx] = tmp;
    }

    const cell = empties[depth];
    const r = ROW[cell];
    const c = COL[cell];
    const b = BOX[cell];

    for (let d = 1; d <= 9; d++) {
      const bit = 1 << d;
      if ((bestAvail & bit) === 0) continue;

      working[cell] = d;
      rowMask[r] |= bit;
      colMask[c] |= bit;
      boxMask[b] |= bit;

      const reachedLimit = search(depth + 1);

      rowMask[r] &= ~bit;
      colMask[c] &= ~bit;
      boxMask[b] &= ~bit;
      working[cell] = 0;

      if (reachedLimit) {
        if (bestIdx !== depth) {
          const tmp = empties[depth];
          empties[depth] = empties[bestIdx];
          empties[bestIdx] = tmp;
        }
        return true;
      }
    }

    if (bestIdx !== depth) {
      const tmp = empties[depth];
      empties[depth] = empties[bestIdx];
      empties[bestIdx] = tmp;
    }
    return false;
  }

  search(0);
  return count === 1 ? solution : null;
}

function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function generateSolvedGrid() {
  const grid = new Array(81).fill(0);
  const rowMask = new Uint16Array(9);
  const colMask = new Uint16Array(9);
  const boxMask = new Uint16Array(9);

  // Fill the 3 independent diagonal 3x3 boxes first for speed & randomness
  for (const boxStartRow of [0, 3, 6]) {
    const digits = shuffleInPlace([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    let idx = 0;
    for (let dr = 0; dr < 3; dr++) {
      for (let dc = 0; dc < 3; dc++) {
        const r = boxStartRow + dr;
        const c = boxStartRow + dc;
        const cell = r * 9 + c;
        const d = digits[idx++];
        const bit = 1 << d;
        grid[cell] = d;
        rowMask[r] |= bit;
        colMask[c] |= bit;
        boxMask[BOX[cell]] |= bit;
      }
    }
  }

  const empties = [];
  for (let i = 0; i < 81; i++) {
    if (grid[i] === 0) empties.push(i);
  }
  const numEmpties = empties.length;

  function fill(depth) {
    if (depth === numEmpties) return true;

    let bestIdx = depth;
    let minCandidates = 10;
    let bestAvail = 0;

    for (let i = depth; i < numEmpties; i++) {
      const cell = empties[i];
      const avail = ALL_MASK & ~(rowMask[ROW[cell]] | colMask[COL[cell]] | boxMask[BOX[cell]]);
      if (avail === 0) return false;
      const pc = POPCOUNT[avail];
      if (pc < minCandidates) {
        minCandidates = pc;
        bestIdx = i;
        bestAvail = avail;
        if (pc === 1) break;
      }
    }

    if (bestIdx !== depth) {
      const tmp = empties[depth];
      empties[depth] = empties[bestIdx];
      empties[bestIdx] = tmp;
    }

    const cell = empties[depth];
    const r = ROW[cell];
    const c = COL[cell];
    const b = BOX[cell];

    const candidates = [];
    for (let d = 1; d <= 9; d++) {
      if (bestAvail & (1 << d)) candidates.push(d);
    }
    shuffleInPlace(candidates);

    for (const d of candidates) {
      const bit = 1 << d;
      grid[cell] = d;
      rowMask[r] |= bit;
      colMask[c] |= bit;
      boxMask[b] |= bit;

      if (fill(depth + 1)) return true;

      rowMask[r] &= ~bit;
      colMask[c] &= ~bit;
      boxMask[b] &= ~bit;
      grid[cell] = 0;
    }

    if (bestIdx !== depth) {
      const tmp = empties[depth];
      empties[depth] = empties[bestIdx];
      empties[bestIdx] = tmp;
    }
    return false;
  }

  fill(0);
  return grid;
}

export function normalizeDifficulty(difficulty) {
  return Object.hasOwn(DIFFICULTY_CONFIG, difficulty) ? difficulty : 'medium';
}

export function generatePuzzle(difficulty = 'medium') {
  const level = normalizeDifficulty(difficulty);
  const { minClues, maxClues, targetClues } = DIFFICULTY_CONFIG[level];

  let bestResult = null;
  let bestDistance = Infinity;

  const maxAttempts = level === 'expert' ? 12 : 6;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const solution = generateSolvedGrid();
    const working = solution.slice();
    let clues = 81;

    // 1. Symmetric pair digging (indices 0..40 paired with 80 - i)
    const pairs = shuffleInPlace(Array.from({ length: 41 }, (_, i) => i));
    for (const i of pairs) {
      if (clues <= targetClues) break;
      const j = 80 - i;
      const removeCount = i === j ? 1 : 2;
      if (clues - removeCount < minClues) continue;

      const prevI = working[i];
      const prevJ = working[j];
      working[i] = 0;
      working[j] = 0;

      if (countSolutions(working, 2) === 1) {
        clues -= removeCount;
      } else {
        working[i] = prevI;
        working[j] = prevJ;
      }
    }

    // 2. Single-cell digging fallback if symmetric pass stayed above maxClues
    if (clues > maxClues) {
      const remaining = [];
      for (let i = 0; i < 81; i++) {
        if (working[i] !== 0) remaining.push(i);
      }
      shuffleInPlace(remaining);

      for (const i of remaining) {
        if (clues <= targetClues) break;
        const prev = working[i];
        working[i] = 0;
        if (countSolutions(working, 2) === 1) {
          clues--;
        } else {
          working[i] = prev;
        }
      }
    }

    const inRange = clues >= minClues && clues <= maxClues;
    const distance = Math.abs(clues - targetClues) + (inRange ? 0 : 100);

    if (distance < bestDistance) {
      bestDistance = distance;
      bestResult = {
        givens: working,
        solution,
        difficulty: level,
        clueCount: clues,
        emptyCount: 81 - clues,
      };
    }

    if (inRange && Math.abs(clues - targetClues) <= 1) {
      break;
    }
  }

  return bestResult;
}
