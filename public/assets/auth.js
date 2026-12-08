import { $, api } from './api.js';

function show(view) {
  $('#login-view').hidden = view !== 'login';
  $('#register-view').hidden = view !== 'register';
}

async function loadSession() {
  const { ok } = await api('/api/me');
  if (ok) {
    location.replace('/dashboard');
    return;
  }
  show('login');
}

$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#error').textContent = '';
  $('#submit').disabled = true;

  const { ok, data } = await api('/api/login', {
    method: 'POST',
    body: { email: $('#email').value, password: $('#password').value },
  });

  $('#submit').disabled = false;
  if (!ok) {
    $('#error').textContent = data?.error || 'Could not sign in.';
    return;
  }
  $('#password').value = '';
  location.replace('/dashboard');
});

$('#to-register').addEventListener('click', () => {
  $('#error').textContent = '';
  show('register');
});

$('#to-login').addEventListener('click', () => {
  $('#reg-error').textContent = '';
  show('login');
});

$('#register-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#reg-error').textContent = '';
  $('#register-submit').disabled = true;

  const { ok, data } = await api('/api/register', {
    method: 'POST',
    body: {
      email: $('#reg-email').value,
      password: $('#reg-password').value,
      fullName: $('#reg-name').value,
    },
  });

  $('#register-submit').disabled = false;
  if (!ok) {
    $('#reg-error').textContent = data?.error || 'Could not create the account.';
    return;
  }
  $('#reg-password').value = '';
  location.replace('/dashboard');
});

loadSession();
