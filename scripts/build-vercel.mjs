import {readdirSync,readFileSync} from 'node:fs';
const expected=['absence.css','absence.html','absence.js','app.js','course-view.js','favicon.svg','index.html','language.js','styles.css','updates.html'];
const actual=readdirSync('public').sort();
if(JSON.stringify(actual)!==JSON.stringify(expected))throw Error('Unexpected public files; review before deployment.');
for(const file of expected)if(!readFileSync('public/'+file).length)throw Error('Empty public asset');
console.log('Vercel static assets ready. API uses the persistent backend; no local DB or credentials are published.');
