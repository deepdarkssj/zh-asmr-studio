const video = document.querySelector('video');
const companion = document.querySelector('#echan');
const toggle = document.querySelector('#toggle-echan');
toggle.hidden = false;
toggle.addEventListener('click', () => {
  companion.hidden = !companion.hidden;
  toggle.setAttribute('aria-pressed', String(!companion.hidden));
});

const chapters = document.querySelector('.chapters');
const buttons = [...chapters.querySelectorAll('button')];

function updateChapter() {
  const current = buttons.findLast((button) => video.currentTime >= Number(button.dataset.start));
  for (const button of buttons) {
    button.setAttribute('aria-current', String(current === button && !video.ended));
  }
}

for (const button of buttons) {
  button.addEventListener('click', async () => {
    video.currentTime = Number(button.dataset.start);
    updateChapter();
    try {
      await video.play();
    } catch (error) {
      if (error.name !== 'AbortError') video.focus();
    }
  });
}
video.addEventListener('timeupdate', updateChapter);
video.addEventListener('ended', updateChapter);
chapters.hidden = false;
updateChapter();

const copy = document.querySelector('#copy');
const command = document.querySelector('code');
if (navigator.clipboard) {
  let resetTimer;
  copy.hidden = false;
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(command.textContent);
      copy.textContent = 'Copied!';
    } catch {
      window.getSelection().selectAllChildren(command);
      copy.textContent = 'Selected';
    }
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      copy.textContent = 'Copy';
    }, 2000);
  });
}
