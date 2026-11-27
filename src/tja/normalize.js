const startCommand = /^\s*#START\s*(?:\/\/.*)?$/i;
const endCommand = /^\s*#END\s*(?:\/\/.*)?$/i;

export function courseBody(text) {
  const lines = text.split(/\r\n?|\n/);
  const start = lines.findIndex((line) => startCommand.test(line));
  const end = lines.findIndex(
    (line, index) => index > start && endCommand.test(line),
  );
  if (start < 0 || end < 0) throw new Error('谱面起止无效。');
  return lines.slice(start + 1, end);
}

export function endsInGogo(course) {
  for (let index = course.events.length - 1; index >= 0; index--) {
    const { command } = course.events[index];
    if (command === 'GOGOSTART') return true;
    if (command === 'GOGOEND') return false;
  }
  return false;
}

/** Keep original timing and commands, retain only the chosen course, rewrite WAVE. */
export function normalizeChart(document, difficulty, wave) {
  const lines = document.text.replace(/\r\n?/g, '\n').split('\n');
  const global = Object.entries({ ...document.headers, WAVE: wave }).map(
    ([key, value]) => `${key}:${value}`,
  );
  const courses = document.courses;
  const index = courses.findIndex((course) => course.difficulty === difficulty);
  if (index < 0) throw new Error('所选难度不存在。');
  // Validator guarantees paired START / END and a course header for each course.
  const starts = lines.flatMap((line, i) =>
    startCommand.test(line) ? [i] : [],
  );
  const end = lines.findIndex(
    (line, i) => i >= starts[index] && endCommand.test(line),
  );
  const headers = Object.entries(courses[index].headers).map(
    ([key, value]) => `${key}:${value}`,
  );
  return `${[...global, ...headers, ...lines.slice(starts[index], end + 1)].join('\n').trim()}\n`;
}
