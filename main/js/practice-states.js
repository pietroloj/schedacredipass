window.CredipassStates = {
  da_istruire: {"label": "Da avviare", "step": 0, "percent": 0, "next": "In raccolta documenti"},
  attesa_documenti: {"label": "In raccolta documenti", "step": 1, "percent": 14, "next": "In verifica"},
  in_verifica: {"label": "In verifica", "step": 2, "percent": 29, "next": "Caricata in banca"},
  caricato_banca: {"label": "Caricata in banca", "step": 3, "percent": 43, "next": "In istruttoria banca"},
  valutazione_reddituale: {"label": "In istruttoria banca", "step": 4, "percent": 57, "next": "In integrazione banca"},
  integrazione_banca: {"label": "In integrazione banca", "step": 5, "percent": 71, "next": "Pre-stipula"},
  voucher_approvato: {"label": "Voucher approvato", "step": 5.5, "percent": 78, "next": "Verifica i prossimi passaggi con il consulente", "optional": true},
  pre_stipula: {"label": "Pre-stipula", "step": 6, "percent": 86, "next": "Stipulata"},
  stipulato: {"label": "Stipulata", "step": 7, "percent": 100, "next": "Contatta il consulente per ulteriori informazioni."},
  sospesa: {"label": "Sospesa", "step": -1, "percent": 0, "next": "Contatta il consulente per ulteriori informazioni."},
  rinunciata: {"label": "Rinunciata", "step": -1, "percent": 0, "next": "Contatta il consulente per ulteriori informazioni."}
};
