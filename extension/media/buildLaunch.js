'use strict';

function build_launch_controls(state) {
  const {choices = [], selected} = state.launch || {};
  if (state.launch?.debugId) {
    const label=state.launch.starting ? tr('取消启动','Cancel launch') : tr('停止调试','Stop debugging');
    return '<button type="button" data-act="build-open:debug" class="plain">'+label+'</button>';
  }
  const disabled = state.busy || !state.trusted || !state.folder;
  const caption = choices.length ? tr('调试', 'Debug') : tr('自动调试', 'Auto debug');
  const title = choices.length === 1 ? caption + ' · ' + choices[0].label : caption;
  const button = '<button type="button" data-act="build-open:debug" class="plain" title="'+esc(title)+
    '" aria-label="'+esc(title)+'"'+(disabled ? ' disabled' : '')+'>'+esc(caption)+'</button>';
  if (choices.length < 2) return button;
  const label = tr('启动配置', 'Launch configuration');
  const options = choices.map(({id, label}) =>
    '<option value="'+esc(id)+'"'+(id === selected ? ' selected' : '')+'>'+esc(label)+'</option>');
  return '<span class="build-launch"><select id="build-launch-choice" aria-label="'+label+'" title="'+label+'"'+
    (disabled ? ' disabled' : '')+'>'+options.join('')+'</select>'+button+'</span>';
}

function start_build_debug(root, state) {
  if (state.launch?.debugId) return send('stopDebug',state.launch.debugId);
  const id = root.querySelector('#build-launch-choice')?.value || state.launch?.choices[0]?.id || '';
  send('launch', id);
}
