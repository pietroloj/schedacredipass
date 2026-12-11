function title(value) {
  return String(value || '').replace(/[_-]+/g,' ').replace(/\s+/g,' ').trim().toLocaleLowerCase('it-IT').replace(/(^|[\s(])\p{L}/gu,x=>x.toLocaleUpperCase('it-IT'));
}
function displaySource(lead) {
  const source=String(lead.source || '').trim();
  const professionecasa = /^professione[ _-]*casa(?:\s+(.+))?$/i.exec(source);
  if (professionecasa) {
    const branch = [lead.convention, lead.partner, lead.subchannel].map(value =>
      String(value || '').match(/\(([^()]+)\)\s*$/)?.[1]?.trim()
    ).find(value => value && !/^network$/i.test(value)) || professionecasa[1] || '';
    const label = /^san\s*nicola(?:\s*la\s*strada)?$/i.test(branch) ? 'San Nicola' : title(branch);
    return label ? `Professionecasa ${label}` : 'Professionecasa';
  }
  if (/^santucci[_\s-]*tik\s*tok$/i.test(source)) return 'Santucci Tik Tok';
  return [title(source || 'Da verificare'),title(lead.subchannel),title(lead.partner)].filter(Boolean).join(' / ');
}
module.exports={title,displaySource};
