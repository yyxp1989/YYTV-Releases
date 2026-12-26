const title = document.querySelector('#title');
const form = document.querySelector('#form');
const status = document.querySelector('#status');
const submit = document.querySelector('#submit');
const password = document.querySelector('#password');
const resetting = location.pathname === '/mail/reset';
const token = location.hash.slice(1);
history.replaceState(null, '', location.pathname);

if (resetting) {
  title.textContent = '重置密码';
  submit.textContent = '保存新密码';
  document.querySelector('#password-field').hidden = false;
  password.required = true;
  const toggle = document.querySelector('#toggle');
  toggle.addEventListener('click', () => {
    password.type = password.type === 'password' ? 'text' : 'password';
    toggle.title = password.type === 'password' ? '显示密码' : '隐藏密码';
    toggle.setAttribute('aria-label', toggle.title);
  });
}
if (/^[a-f0-9]{64}$/.test(token)) {
  form.hidden = false;
} else {
  status.textContent = '链接无效，请返回 YYTV 重新申请。';
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  submit.disabled = true;
  try {
    const response = await fetch(resetting ? '/v1/account-reset' : '/v1/account-confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(resetting ? { token, password: password.value } : { token }),
    });
    const data = await response.json();
    if (!response.ok) { status.textContent = data.error || '操作未完成，请重试。'; return; }
    form.hidden = true;
    password.value = '';
    status.textContent = resetting ? '密码已重置，请回到 YYTV 重新登录。' : '邮箱已确认，可以回到 YYTV 继续。';
  } catch {
    status.textContent = '连接暂不可用，请重试。';
  } finally {
    submit.disabled = false;
  }
});
