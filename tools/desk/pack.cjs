const fs = require('node:fs');
const path = require('node:path');

function pack() {
  const read = file => fs.readFileSync(path.join(__dirname,file),'utf8');
  let html = read('index.html');
  const files = ['desk.css','core.js','desk.js'];
  for (const file of files) {
    const css = file.endsWith('.css');
    const tag = css ? 'style' : 'script';
    const source = css ? '<link rel="stylesheet" href="'+file+'">' : '<script src="'+file+'"></script>';
    const content = read(file);
    if (!html.includes(source) || content.toLowerCase().includes('</'+tag))
      throw new Error('Check embedded resource: '+file);
    html = html.replace(source, () => '<'+tag+'>\n'+content+'\n</'+tag+'>');
  }
  return html;
}

if (require.main === module) {
  const destination = path.join(__dirname,'OS-Lab-Desk.html');
  fs.writeFileSync(destination,pack());
  console.log(destination);
}
module.exports = pack;
