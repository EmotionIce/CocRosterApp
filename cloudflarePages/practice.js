const panel = document.querySelector('.planner');
const hall = panel.querySelector('#hall');
const army = panel.querySelector('#army');
const goal = panel.querySelector('#goal');
const message = panel.querySelector('#message');
const status = panel.querySelector('[role="status"]');
const button = panel.querySelector('button');

function update() {
  status.textContent = '';
  const level = hall.valueAsNumber;
  button.disabled = !Number.isInteger(level) || level < 1 || level > 19;
  const troops = army.value.trim();
  message.value = button.disabled ? 'Enter a Town Hall from 1 to 19.' :
    `Can someone post a TH${level} friendly challenge? I want to practice${troops ? ' with ' + troops : ''} and learn to ${goal.value}. Could we repeat the same base for three attacks?`;
}

panel.addEventListener('input', update);
button.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(message.value);
    status.textContent = 'Copied';
  } catch {
    message.select();
    status.textContent = 'Select Copy on your device.';
  }
});
update();
