import { acceptanceDatabaseName, writeAcceptanceFixture, readAcceptanceFixture, deleteAcceptanceFixture } from '../tests/browser-cases.mjs';

const checkNode = id => document.getElementById(id);
const checkRows = new Map();
if (location.protocol !== 'file:') checkNode('openApp').href = './';
let checkRunId = null, checkBusy = false, checkCanReload = false;
function checkMessage(message, failed = false) { checkNode('status').textContent = message; checkNode('status').dataset.failed = String(failed); }
function updateCheckButtons() {
  checkNode('begin').disabled = checkBusy;
  checkNode('reload').disabled = checkBusy || !checkCanReload;
  checkNode('cleanup').disabled = checkBusy || !checkRunId;
}
function checkReport({ title, status, message }) {
  let row = checkRows.get(title);
  if (!row) { row = document.createElement('li'); checkRows.set(title, row); checkNode('results').appendChild(row); }
  row.textContent = `${status === 'passed' ? '通过' : status === 'failed' ? '失败' : '检查中'} · ${title}${message ? `：${message}` : ''}`;
}
function clearCheckRows() { checkRows.clear(); checkNode('results').replaceChildren(); }
async function startBrowserCheck() {
  if (checkBusy) return;
  checkBusy = true; checkCanReload = false; updateCheckButtons(); clearCheckRows();
  try {
    if (checkRunId) await deleteAcceptanceFixture(checkRunId);
    checkRunId = crypto.randomUUID(); location.hash = `check=${checkRunId}`;
    checkMessage('正在保存测试记录和真实附件，请保留此页面。');
    await writeAcceptanceFixture(checkRunId, { report: checkReport });
    checkCanReload = true;
    checkMessage('保存和重新连接检查通过。请点击“2. 刷新页面验证”，检查页面重新载入后能否恢复全部资料。');
  } catch (error) { checkMessage(`检查未通过：${error.message} 请勿将此结果当作正式系统验收通过。`, true); }
  finally { checkBusy = false; updateCheckButtons(); }
}
async function restoreBrowserCheck() {
  const match = /^#check=([0-9a-f-]+)$/i.exec(location.hash);
  if (!match) return;
  try { acceptanceDatabaseName(match[1]); checkRunId = match[1]; } catch { checkMessage('验收地址无效，请点击开始保存检查。', true); return; }
  checkBusy = true; updateCheckButtons(); checkMessage('正在重新读取之前保存的测试资料和全部附件内容。');
  try {
    await readAcceptanceFixture(checkRunId, { report: checkReport }); checkCanReload = true;
    checkMessage('重新载入后核对通过：1 笔收货、4 份原文件、1 张送货单和 1 个车牌均完整。接着请按下方步骤验收三个面板，完成后清理测试资料。');
  } catch (error) { checkMessage(`重新读取未通过：${error.message} 若之前的检查中途停止，可清理后重新开始。`, true); }
  finally { checkBusy = false; updateCheckButtons(); }
}
checkNode('begin').addEventListener('click', startBrowserCheck);
checkNode('reload').addEventListener('click', () => { if (!checkBusy && checkCanReload) location.reload(); });
checkNode('cleanup').addEventListener('click', async () => {
  if (checkBusy || !checkRunId) return;
  checkBusy = true; updateCheckButtons();
  try { await deleteAcceptanceFixture(checkRunId); checkRunId = null; checkCanReload = false; location.hash = ''; checkMessage('测试资料已清理；正式收货和送货资料未改动。'); }
  catch (error) { checkMessage(error.message, true); }
  finally { checkBusy = false; updateCheckButtons(); }
});
window.addEventListener('beforeunload', event => { if (checkBusy) { event.preventDefault(); event.returnValue = ''; } });
void restoreBrowserCheck();
