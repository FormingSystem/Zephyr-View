'use strict';

/** Compare lines within the changed range. Keep the row number on each side of a change. */
function draft_diff(original, draft) {
  const lines = text => text ? text.split(/\r?\n/) : [];
  const before = lines(original), after = lines(draft);
  let start = 0, end_before = before.length, end_after = after.length;
  while (start < end_before && start < end_after && before[start] === after[start]) start++;
  while (end_before > start && end_after > start && before[end_before-1] === after[end_after-1]) {
    end_before--; end_after--;
  }
  const runs = [];
  let count = 0;
  let left = start, right = start, first_left = start, first_right = start;
  function finish_run() {
    if (left > first_left) runs.push({added:false,offset:first_left,length:left-first_left});
    if (right > first_right) runs.push({added:true,offset:first_right,length:right-first_right});
    count += (left-first_left) + (right-first_right);
  }
  const before_index = line_index(before,start,end_before);
  const after_index = line_index(after,start,end_after);
  while (left < end_before && right < end_after) {
    if (before[left] === after[right]) {
      finish_run();
      first_left = ++left;
      first_right = ++right;
      continue;
    }
    const removed = distance_to(before_index,after[right],left);
    const added = distance_to(after_index,before[left],right);
    if (removed === Infinity && added === Infinity) { left++; right++; }
    else if (removed <= added) left += removed;
    else right += added;
  }
  left = end_before;
  right = end_after;
  finish_run();
  return {count, rows:(offset, limit) => change_rows(runs,before,after,offset,limit)};
}

function change_rows(runs,before,after,offset,limit) {
  const rows = [];
  for (const run of runs) {
    if (offset >= run.length) { offset -= run.length; continue; }
    const lines = run.added ? after : before;
    const size = Math.min(run.length-offset, limit-rows.length);
    for (let i = 0; i < size; i++) {
      const index = run.offset + offset + i;
      rows.push({added:run.added, line:index+1, text:lines[index]});
    }
    if (rows.length === limit) break;
    offset = 0;
  }
  return rows;
}

function line_index(lines,start,end) {
  const index = new Map();
  for (let i = start; i < end; i++) {
    const matches = index.get(lines[i]);
    if (matches) matches.push(i);
    else index.set(lines[i],[i]);
  }
  return index;
}

function distance_to(index,line,from) {
  const matches = index.get(line);
  if (!matches) return Infinity;
  let low = 0, high = matches.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (matches[middle] < from) low = middle + 1;
    else high = middle;
  }
  return low === matches.length ? Infinity : matches[low] - from;
}

/** Rebase only the acknowledged draft; keystrokes after Save remain editable. */
function acknowledge_draft(drafts, request, base) {
  const draft = drafts?.get(request.file);
  if (!draft || draft.base !== request.base) return;
  if (draft.text === request.text) drafts.delete(request.file);
  else Object.assign(draft,{base,original:request.text});
}

class draft_preview {
  constructor() { this.page_size = 32; }

  render(file, original, text, current_source) {
    if (!this.cached || this.file !== file || this.original !== original || this.text !== text) {
      Object.assign(this,{file,original,text,cached:draft_diff(original,text),page:0});
    }
    const start = this.page*this.page_size;
    const rows = this.cached.rows(start,this.page_size);
    const body = rows.map(row => '<li class="draft-line '+(row.added?'add':'remove')+'"><span>'+
      (row.added?'+':'−')+' '+row.line+'</span><code>'+esc(row.text||'↵')+'</code></li>').join('');
    const legend = current_source ? tr('− 当前工程文件　+ 草稿','− Current project file　+ Draft') :
      tr('− 编辑前　+ 草稿','− Before editing　+ Draft');
    const pages = Math.ceil(this.cached.count / this.page_size);
    const page = pages > 1 ? '<div class="actions">'+b(tr('上一页','Previous'),'studio:previous','','',!this.page)+
      '<small>'+(this.page+1)+' / '+pages+'</small>'+b(tr('下一页','Next'),'studio:next','','',this.page+1>=pages)+'</div>' : '';
    return '<div class="draft-diff"><small>'+legend+'</small><ul>'+body+'</ul>'+page+'</div>';
  }

  move(offset) {
    if (this.cached) this.page = Math.max(0,Math.min(Math.ceil(this.cached.count/this.page_size)-1,this.page+offset));
  }
}

if (typeof module !== 'undefined') module.exports = {draft_diff, acknowledge_draft};
