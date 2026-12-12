import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DIFFICULTY_CONFIG,
  PEERS,
  countSolutions,
  generatePuzzle,
  generateSolvedGrid,
  isValidGrid,
  solveSudoku,
} from '../src/sudoku.js';

describe('Sudoku Engine', () => {
  it('precomputes 20 unique peers for each of the 81 cells', () => {
    assert.equal(PEERS.length, 81);
    for (let i = 0; i < 81; i++) {
      assert.equal(PEERS[i].length, 20);
      assert.equal(new Set(PEERS[i]).size, 20);
      assert.equal(PEERS[i].includes(i), false);
    }
  });

  it('generates complete valid 9x9 solved grids', () => {
    for (let k = 0; k < 5; k++) {
      const grid = generateSolvedGrid();
      assert.equal(grid.length, 81);
      assert.equal(isValidGrid(grid), true);
      assert.equal(grid.includes(0), false);
    }
  });

  it('validates grids and detects unsolvable or multi-solution boards', () => {
    assert.equal(isValidGrid([1, 2, 3]), false);
    const bad = new Array(81).fill(0);
    bad[0] = 5;
    bad[1] = 5;
    assert.equal(isValidGrid(bad), false);
    assert.equal(countSolutions(bad, 2), 0);

    const empty = new Array(81).fill(0);
    assert.equal(countSolutions(empty, 2), 2);
    assert.equal(solveSudoku(empty), null);
  });

  for (const [diff, cfg] of Object.entries(DIFFICULTY_CONFIG)) {
    it(`generates unique-solution ${diff} puzzles within calibrated clue bounds`, () => {
      for (let round = 0; round < 4; round++) {
        const puzzle = generatePuzzle(diff);
        assert.equal(puzzle.difficulty, diff);
        assert.equal(puzzle.givens.length, 81);
        assert.equal(puzzle.solution.length, 81);
        assert.equal(isValidGrid(puzzle.solution), true);
        assert.equal(puzzle.solution.includes(0), false);
        assert.ok(
          puzzle.clueCount >= cfg.minClues && puzzle.clueCount <= cfg.maxClues,
          `${diff} clueCount ${puzzle.clueCount} outside [${cfg.minClues}, ${cfg.maxClues}]`
        );
        assert.equal(puzzle.clueCount + puzzle.emptyCount, 81);

        for (let i = 0; i < 81; i++) {
          if (puzzle.givens[i] !== 0) {
            assert.equal(puzzle.givens[i], puzzle.solution[i]);
          }
        }

        assert.equal(countSolutions(puzzle.givens, 2), 1);
        assert.deepEqual(solveSudoku(puzzle.givens), puzzle.solution);
      }
    });
  }
});
