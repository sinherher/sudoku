export class SudokuBoardController {
  constructor({ boardEl, minigridEl, numpadEl, onPlaceDigit, onNotesChanged }) {
    this.boardEl = boardEl;
    this.minigridEl = minigridEl;
    this.numpadEl = numpadEl;
    this.onPlaceDigit = onPlaceDigit;
    this.onNotesChanged = onNotesChanged;

    this.givens = new Array(81).fill(0);
    this.board = new Array(81).fill(0);
    this.notes = new Array(81).fill(0);
    this.undoStack = [];
    this.selectedCell = -1;
    this.notesMode = false;
    this.locked = false;

    this.cellEls = [];
    this.miniEls = [];
    this.numBtns = [];

    this.buildBoardDom();
    this.buildMinigridDom();
    this.bindNumpad();
  }

  buildBoardDom() {
    this.boardEl.innerHTML = '';
    this.cellEls = [];

    for (let i = 0; i < 81; i++) {
      const r = Math.floor(i / 9);
      const c = i % 9;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = `cell-${i}`;
      btn.className = 'sudoku-cell';
      btn.dataset.index = String(i);
      btn.dataset.row = String(r);
      btn.dataset.col = String(c);
      btn.setAttribute('role', 'gridcell');
      btn.setAttribute('aria-label', `Row ${r + 1} Column ${c + 1}`);

      const digitSpan = document.createElement('span');
      digitSpan.className = 'cell-digit';

      const notesGrid = document.createElement('div');
      notesGrid.className = 'cell-notes';
      for (let n = 1; n <= 9; n++) {
        const slot = document.createElement('span');
        slot.className = 'note-slot';
        slot.dataset.note = String(n);
        notesGrid.appendChild(slot);
      }

      btn.appendChild(digitSpan);
      btn.appendChild(notesGrid);
      btn.addEventListener('click', () => this.selectCell(i));
      this.boardEl.appendChild(btn);
      this.cellEls.push(btn);
    }
  }

  buildMinigridDom() {
    this.minigridEl.innerHTML = '';
    this.miniEls = [];
    for (let i = 0; i < 81; i++) {
      const div = document.createElement('div');
      div.className = 'mini-cell';
      this.minigridEl.appendChild(div);
      this.miniEls.push(div);
    }
  }

  bindNumpad() {
    this.numBtns = Array.from(this.numpadEl.querySelectorAll('.num-btn'));
    for (const btn of this.numBtns) {
      btn.addEventListener('click', () => {
        const digit = Number(btn.dataset.num);
        this.handleDigitInput(digit);
      });
    }
  }

  loadPuzzle({ givens, board, notes }) {
    this.givens = givens.slice();
    this.board = board ? board.slice() : givens.slice();
    this.notes = notes ? notes.slice() : new Array(81).fill(0);
    this.undoStack = [];
    this.locked = false;

    const firstEmpty = this.board.findIndex((v) => v === 0);
    this.selectedCell = firstEmpty >= 0 ? firstEmpty : 0;

    this.renderBoard();
    this.renderNumpadCounts();
  }

  setLocked(locked) {
    this.locked = Boolean(locked);
  }

  setNotesMode(enabled) {
    this.notesMode = Boolean(enabled);
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  selectCell(index) {
    if (index < 0 || index >= 81) return;
    this.selectedCell = index;
    this.renderHighlights();
  }

  moveSelection(dr, dc) {
    if (this.selectedCell < 0) {
      this.selectCell(0);
      return;
    }
    const r = (Math.floor(this.selectedCell / 9) + dr + 9) % 9;
    const c = ((this.selectedCell % 9) + dc + 9) % 9;
    this.selectCell(r * 9 + c);
  }

  handleDigitInput(digit) {
    if (this.locked || this.selectedCell < 0) return;
    const cell = this.selectedCell;
    if (this.board[cell] !== 0) return;

    if (this.notesMode) {
      const prevMask = this.notes[cell];
      const nextMask = prevMask ^ (1 << digit);
      this.notes[cell] = nextMask;
      this.undoStack.push([{ cell, prevMask, nextMask }]);
      this.onNotesChanged(cell, nextMask);
      this.renderCell(cell);
      this.renderHighlights();
    } else {
      this.onPlaceDigit(cell, digit);
    }
  }

  eraseSelectedNotes() {
    if (this.locked || this.selectedCell < 0) return false;
    const cell = this.selectedCell;
    if (this.board[cell] !== 0 || this.notes[cell] === 0) return false;

    const prevMask = this.notes[cell];
    this.notes[cell] = 0;
    this.undoStack.push([{ cell, prevMask, nextMask: 0 }]);
    this.onNotesChanged(cell, 0);
    this.renderCell(cell);
    return true;
  }

  undo() {
    if (this.locked || this.undoStack.length === 0) return false;
    const changes = this.undoStack.pop();
    for (const item of changes) {
      if (this.board[item.cell] === 0) {
        this.notes[item.cell] = item.prevMask;
        this.onNotesChanged(item.cell, item.prevMask);
        this.renderCell(item.cell);
      }
    }
    this.renderHighlights();
    return true;
  }

  applyConfirmedMove({ cell, value, notes, isHint = false }) {
    this.board[cell] = value;
    if (Array.isArray(notes) && notes.length === 81) {
      this.notes = notes.slice();
    } else {
      this.notes[cell] = 0;
    }
    this.selectedCell = cell;
    this.renderBoard();
    this.renderNumpadCounts();

    if (isHint) {
      const el = this.cellEls[cell];
      el.classList.add('is-hint-flash');
      setTimeout(() => el.classList.remove('is-hint-flash'), 900);
    }
  }

  flashMistake(cell, wrongDigit) {
    const el = this.cellEls[cell];
    if (!el) return;
    const digitSpan = el.querySelector('.cell-digit');
    const notesEl = el.querySelector('.cell-notes');

    el.classList.remove('is-error');
    void el.offsetWidth;
    el.classList.add('is-error');
    digitSpan.textContent = String(wrongDigit);
    notesEl.hidden = true;

    setTimeout(() => {
      el.classList.remove('is-error');
      this.renderCell(cell);
      this.renderHighlights();
    }, 440);
  }

  updateOpponentMask(filledMask) {
    if (typeof filledMask !== 'string' || filledMask.length !== 81) return;
    for (let i = 0; i < 81; i++) {
      const el = this.miniEls[i];
      const ch = filledMask[i];
      el.className = 'mini-cell';
      if (ch === '1') {
        el.classList.add('is-given');
      } else if (ch === '2') {
        el.classList.add('is-solved');
      }
    }
  }

  resetOpponentMask(givens) {
    for (let i = 0; i < 81; i++) {
      const el = this.miniEls[i];
      el.className = 'mini-cell';
      if (givens && givens[i] !== 0) {
        el.classList.add('is-given');
      }
    }
  }

  renderCell(i) {
    const el = this.cellEls[i];
    const digitSpan = el.querySelector('.cell-digit');
    const notesEl = el.querySelector('.cell-notes');
    const val = this.board[i];
    const isGiven = this.givens[i] !== 0;

    el.classList.toggle('is-given', isGiven);
    el.classList.toggle('is-user', !isGiven && val !== 0);

    if (val !== 0) {
      digitSpan.textContent = String(val);
      notesEl.hidden = true;
    } else {
      digitSpan.textContent = '';
      const mask = this.notes[i];
      notesEl.hidden = mask === 0;
      if (mask !== 0) {
        const slots = notesEl.children;
        for (let n = 1; n <= 9; n++) {
          slots[n - 1].textContent = (mask & (1 << n)) ? String(n) : '';
        }
      }
    }
  }

  renderHighlights() {
    const sel = this.selectedCell;
    const selRow = sel >= 0 ? Math.floor(sel / 9) : -1;
    const selCol = sel >= 0 ? sel % 9 : -1;
    const selBox = sel >= 0 ? Math.floor(selRow / 3) * 3 + Math.floor(selCol / 3) : -1;
    const activeDigit = sel >= 0 ? this.board[sel] : 0;

    for (let i = 0; i < 81; i++) {
      const el = this.cellEls[i];
      const r = Math.floor(i / 9);
      const c = i % 9;
      const b = Math.floor(r / 3) * 3 + Math.floor(c / 3);

      const isSelected = i === sel;
      const isPeer = sel >= 0 && !isSelected && (r === selRow || c === selCol || b === selBox);
      const isSameDigit = activeDigit > 0 && !isSelected && this.board[i] === activeDigit;

      el.classList.toggle('is-selected', isSelected);
      el.classList.toggle('is-peer', isPeer);
      el.classList.toggle('is-same-digit', isSameDigit);

      if (this.board[i] === 0 && this.notes[i] !== 0) {
        const slots = el.querySelector('.cell-notes').children;
        for (let n = 1; n <= 9; n++) {
          slots[n - 1].classList.toggle('is-same-note', activeDigit === n && (this.notes[i] & (1 << n)) !== 0);
        }
      }
    }
  }

  renderBoard() {
    for (let i = 0; i < 81; i++) {
      this.renderCell(i);
    }
    this.renderHighlights();
  }

  renderNumpadCounts() {
    const counts = new Array(10).fill(0);
    for (let i = 0; i < 81; i++) {
      const v = this.board[i];
      if (v >= 1 && v <= 9) counts[v]++;
    }
    for (const btn of this.numBtns) {
      const d = Number(btn.dataset.num);
      const remaining = Math.max(0, 9 - counts[d]);
      btn.querySelector('.num-rem').textContent = String(remaining);
      btn.classList.toggle('is-complete', remaining === 0);
    }
  }
}
