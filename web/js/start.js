(async () => {
  try {
    await refresh(true);
    await restoreModels();
    init();
  } catch (error) {
    const view=document.querySelector('#chatView');
    view.textContent='工作台加载失败。'+error.message;
    const retry=document.createElement('button');
    retry.className='tbtn';retry.textContent='重新加载';retry.onclick=()=>location.reload();
    view.appendChild(retry);
    console.error(error);
  }
})();
