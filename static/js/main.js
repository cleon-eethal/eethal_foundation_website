document.addEventListener('DOMContentLoaded', function() {
  const mobileMenuToggle = document.getElementById('mobile-menu-toggle');
  const mobileMenu = document.getElementById('mobile-menu');

  if (mobileMenuToggle && mobileMenu) {
    mobileMenuToggle.addEventListener('click', function() {
      mobileMenu.classList.toggle('hidden');
    });
  }

  showAccount();
});

// Login or Logout in the header. Only sites that include the volunteer portal have it.
async function showAccount() {
  const account = document.getElementById('account');
  if (!account) return;

  let signedIn = false;
  let canSignOut = false; // not on a laptop, where nobody has to sign in
  try {
    ({ signedIn = false, canSignOut = false } = await (await fetch('/auth/status')).json());
  } catch {
    // Login still leads to the portal, which explains any problem
  }
  document.querySelectorAll('[data-signed-in]').forEach(function(node) {
    node.classList.toggle('hidden', !signedIn);
    node.classList.toggle('block', signedIn);
  });
  document.querySelectorAll('[data-signed-out]').forEach(function(node) {
    node.classList.toggle('hidden', signedIn);
  });
  const logout = document.getElementById('logout');
  logout.classList.toggle('hidden', !canSignOut);
  account.classList.remove('invisible');

  logout.addEventListener('click', async function() {
    logout.disabled = true;
    try {
      const response = await fetch('/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!response.ok) throw new Error();
      location.reload();
    } catch {
      logout.disabled = false;
      logout.textContent = 'Try again';
    }
  });
}
