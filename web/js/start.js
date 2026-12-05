(async () => {
  try {
    await refresh(true);
    init();
  } catch (error) {
    document.querySelector('#chatView').textContent = '工作台加载失败。' + error.message;
    console.error(error);
  }
})();
