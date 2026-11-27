// Виконується одразу в <head>, до першого малювання: тема, валюта й позначка «JS увімкнено».
// Звичайний (не модульний) скрипт, щоб не було миготіння теми під час завантаження.
(function () {
  var root = document.documentElement;
  root.classList.add('js');
  try {
    var theme = localStorage.getItem('luna:theme');
    if (theme !== 'light' && theme !== 'dark') {
      theme = root.getAttribute('data-default-theme') || 'light';
    }
    root.setAttribute('data-theme', theme);
    var currency = localStorage.getItem('luna:currency');
    if (currency === 'PLN' || currency === 'UAH' || currency === 'USD') {
      root.setAttribute('data-currency', currency);
    }
  } catch (error) {
    /* localStorage недоступний: лишаємо значення із сервера */
  }
})();
