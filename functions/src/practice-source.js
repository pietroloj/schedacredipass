const {
  onCall,
  HttpsError,
} = require("firebase-functions/v2/https");

const admin =
  require("firebase-admin");


if (!admin.apps.length) {
  admin.initializeApp();
}


const db =
  admin.firestore();


const SOURCE_CATEGORIES = [
  "agenzia_immobiliare",
  "passaparola",
  "diretto",
  "web",
  "altro",
];


function cleanText(
  value,
  max = 240
) {
  return String(
    value
    ??
    ""
  )
  .trim()
  .slice(
    0,
    max
  );
}


function normalizeSource(
  input = {}
) {

  const categoria =
    cleanText(
      input.categoria
    )
    .toLowerCase();

  if (
    !SOURCE_CATEGORIES
      .includes(
        categoria
      )
  ) {
    throw new HttpsError(
      "invalid-argument",
      "Categoria provenienza non valida."
    );
  }

  const normalized = {
    categoria,

    agenziaId:
      null,

    agenziaNome:
      null,

    referenteId:
      null,

    referenteNome:
      null,

    segnalatoDa:
      null,

    tipoSegnalatore:
      null,

    canaleWeb:
      null,

    campagnaWeb:
      null,

    altroDettaglio:
      null,
  };


  if (
    categoria ===
    "agenzia_immobiliare"
  ) {

    normalized.agenziaId =
      cleanText(
        input.agenziaId
      )
      ||
      null;

    normalized.agenziaNome =
      cleanText(
        input.agenziaNome
      )
      ||
      null;

    normalized.referenteId =
      cleanText(
        input.referenteId
      )
      ||
      null;

    normalized.referenteNome =
      cleanText(
        input.referenteNome
      )
      ||
      null;

    if (
      !normalized.agenziaId
      &&
      !normalized.agenziaNome
    ) {
      throw new HttpsError(
        "invalid-argument",
        "Per una pratica da agenzia immobiliare serve almeno il nome dell'agenzia."
      );
    }
  }


  if (
    categoria ===
    "passaparola"
  ) {
    normalized.segnalatoDa =
      cleanText(
        input.segnalatoDa
      )
      ||
      null;

    normalized.tipoSegnalatore =
      cleanText(
        input.tipoSegnalatore
      )
      ||
      null;
  }


  if (
    categoria ===
    "web"
  ) {
    normalized.canaleWeb =
      cleanText(
        input.canaleWeb
      )
      ||
      null;

    normalized.campagnaWeb =
      cleanText(
        input.campagnaWeb
      )
      ||
      null;
  }


  if (
    categoria ===
    "altro"
  ) {
    normalized.altroDettaglio =
      cleanText(
        input.altroDettaglio
      )
      ||
      null;
  }


  return normalized;
}


const salvaProvenienzaPratica =
  onCall(
    {
      region:
        "us-central1",
    },

    async request => {

      const uid =
        request.auth?.uid;

      if (!uid) {
        throw new HttpsError(
          "unauthenticated",
          "Accesso richiesto."
        );
      }

      const practiceId =
        cleanText(
          request.data
            ?.practiceId
        );

      if (!practiceId) {
        throw new HttpsError(
          "invalid-argument",
          "practiceId mancante."
        );
      }

      await require("./operational-security").access(request, practiceId, "modifica_scheda_consulenza");
      const provenienza =
        normalizeSource(
          request.data
            ?.provenienza
          ||
          {}
        );

      if (provenienza.categoria === 'agenzia_immobiliare' && !provenienza.agenziaId) provenienza.agenziaId = provenienza.agenziaNome.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'').slice(0,120);
      const practiceRef =
        db
          .collection(
            "pratiche_mutuo"
          )
          .doc(
            practiceId
          );

      await practiceRef.set(
        {
          tipo_fonte_pratica: provenienza.categoria==='agenzia_immobiliare'?'AGENZIA_IMMOBILIARE':provenienza.categoria==='passaparola'?'SEGNALATORE':'DIRETTO',
          ...(provenienza.categoria==='agenzia_immobiliare'?{segnalatore_riferimento:provenienza.agenziaNome}:{}),
          provenienza: {
            ...provenienza,

            updatedAt:
              admin.firestore
                .FieldValue
                .serverTimestamp(),

            updatedBy:
              uid,
          },
        },
        {
          merge:
            true,
        }
      );

      /*
       * Se l'utente indica un'agenzia, la registriamo/aggiorniamo
       * anche nella rubrica agenzie per riutilizzarla in futuro.
       */
      if (
        provenienza
          .categoria ===
          "agenzia_immobiliare"
        &&
        provenienza
          .agenziaNome
      ) {

        const agencyId =
          provenienza
            .agenziaId
          ||
          provenienza
            .agenziaNome
            .toLowerCase()
            .normalize(
              "NFD"
            )
            .replace(
              /[\u0300-\u036f]/g,
              ""
            )
            .replace(
              /[^a-z0-9]+/g,
              "_"
            )
            .replace(
              /^_+|_+$/g,
              ""
            )
            .slice(
              0,
              120
            );

        const agencyRef = db.collection('agenzie_immobiliari').doc(agencyId);
        await db.runTransaction(async tx => {
          const existing = await tx.get(agencyRef);
          const data = {nome: provenienza.agenziaNome, updatedAt: admin.firestore.FieldValue.serverTimestamp()};
          if (!existing.exists) data.attiva = true;
          tx.set(agencyRef, data, {merge:true});
        });

      }


      return {
        ok:
          true,

        provenienza,
      };

    }
  );


const listaAgenzieImmobiliari =
  onCall(
    {
      region:
        "us-central1",
    },

    async request => {
      await require("./operational-security").staff(request);


      if (
        !request.auth?.uid
      ) {
        throw new HttpsError(
          "unauthenticated",
          "Accesso richiesto."
        );
      }

      const snap =
        await db
          .collection(
            "agenzie_immobiliari"
          )
          .where(
            "attiva",
            "==",
            true
          )
          .limit(
            500
          )
          .get();

      const agencies =
        snap.docs
          .map(
            doc => ({
              id:
                doc.id,

              nome:
                doc.data()
                  ?.nome
                ||
                doc.id,
              email: doc.data()?.email || "",
            })
          )
          .sort(
            (
              a,
              b
            ) =>
              a.nome
                .localeCompare(
                  b.nome,
                  "it"
                )
          );

      return {
        ok:
          true,

        agencies,
      };

    }
  );


function getState(practice = {}) {
  return require('./practice-progress').currentPracticeState(practice);
}


function normalizePracticeSource(practice = {}) {
  /*
   * Fonte autorevole: i campi usati dalla Dashboard Consulente.
   * Manteniamo l'oggetto provenienza come fallback per compatibilità.
   */
  const legacy = practice.provenienza || {};
  const tipo = cleanText(practice.tipo_fonte_pratica).toUpperCase();

  if (tipo === "AGENZIA_IMMOBILIARE") {
    return {
      categoria: "agenzia_immobiliare",
      agenziaId: cleanText(legacy.agenziaId) || null,
      agenziaNome:
        cleanText(practice.segnalatore_riferimento)
        || cleanText(legacy.agenziaNome)
        || "Agenzia non specificata",
      referenteId: cleanText(legacy.referenteId) || null,
      referenteNome:
        cleanText(legacy.referenteNome)
        || cleanText(practice.segnalatore_riferimento)
        || null,
      email:
        cleanText(practice.segnalatore_email)
        || null,
    };
  }

  if (tipo === "SEGNALATORE") {
    return {
      categoria: "passaparola",
      segnalatoDa:
        cleanText(practice.segnalatore_riferimento)
        || cleanText(legacy.segnalatoDa)
        || null,
      email:
        cleanText(practice.segnalatore_email)
        || null,
    };
  }

  if (tipo === "DIRETTA") {
    return { categoria: "diretto" };
  }

  const legacyCategory =
    SOURCE_CATEGORIES.includes(cleanText(legacy.categoria).toLowerCase())
      ? cleanText(legacy.categoria).toLowerCase()
      : "diretto";

  return {
    ...legacy,
    categoria: legacyCategory,
  };
}


function latestPracticeActivityMillis(practice = {}) {
  const values = [
    practice.stato_pratica_aggiornato_il,
    practice.provenienza_aggiornata_il,
    practice.ultimo_aggiornamento_scheda,
    practice.ultimoAggiornamentoIntegrazione,
    practice.attivita_interna_aggiornata_il,
    practice.documentReminderUltimaAttivitaClienteIl,
    practice.documentReminderUltimoInvioIl,
    practice.updatedAt,
    practice.aggiornatoIl,
    practice.createdAt,
    practice.creatoIl,
  ];

  if (Array.isArray(practice.attivita_cliente_log)) {
    for (const event of practice.attivita_cliente_log) {
      if (event && event.data_ms) values.push(Number(event.data_ms));
    }
  }

  if (Array.isArray(practice.attivita_interne)) {
    for (const event of practice.attivita_interne) {
      if (event && event.creato_il) values.push(event.creato_il);
      if (event && event.data_ms) values.push(Number(event.data_ms));
    }
  }

  return Math.max(
    0,
    ...values.map(dateMillis).filter(Boolean)
  );
}


function practiceDocsIncomplete(practice = {}) {
  const required =
    Array.isArray(practice.documenti_richiesti_portale)
      ? practice.documenti_richiesti_portale
          .map(x => cleanText(x).replace(/^doc_/, ""))
          .filter(Boolean)
      : [];

  if (required.length) {
    return required.some(id => practice[`doc_${id}`] !== true);
  }

  if (practice.documentazioneCompleta === false) return true;
  if (practice.documentiCompleti === false) return true;

  return false;
}


function dateMillis(
  value
) {

  if (
    value
    &&
    typeof value.toMillis ===
      "function"
  ) {
    return value.toMillis();
  }

  if (
    typeof value === "number"
    &&
    Number.isFinite(value)
  ) {
    return value;
  }

  const parsed =
    new Date(
      value
      ||
      0
    )
    .getTime();

  return Number.isFinite(
    parsed
  )
    ? parsed
    : 0;
}


function practiceDisplayName(practice = {}) {
  /*
   * Nella lista alert mostriamo sempre Nome + Cognome quando
   * i due campi sono disponibili separatamente.
   */
  const fullName =
    [
      cleanText(
        practice.nome
        || practice.cliente_nome
        || practice.nome_cliente
        || practice.nomeRichiedente
      ),
      cleanText(
        practice.cognome
        || practice.cliente_cognome
        || practice.cognome_cliente
        || practice.cognomeRichiedente
      ),
    ]
      .filter(Boolean)
      .join(" ")
      .trim();

  if (fullName) return fullName;

  const direct =
    cleanText(practice.nome_cognome)
    || cleanText(practice.nomeCompleto)
    || cleanText(practice.cliente_nome_completo)
    || cleanText(practice.nominativo)
    || cleanText(practice.nome_ricerca);

  return direct || cleanText(practice.id) || "Pratica";
}


function missingPracticeDocuments(practice = {}) {
  const required =
    Array.isArray(practice.documenti_richiesti_portale)
      ? practice.documenti_richiesti_portale
          .map(x => cleanText(x).replace(/^doc_/, ""))
          .filter(Boolean)
      : [];

  return required
    .filter(id => practice[`doc_${id}`] !== true)
    .map(id => id.replace(/_/g, " "));
}


function stateIsToProcess(state = "") {
  const s = cleanText(state).toLowerCase();

  return (
    !s
    || s === "non_definito"
    || s === "da_istruire"
    || s.includes("richiest")
    || s.includes("istruire")
    || s.includes("nuova")
    || s.includes("nuovo")
  );
}


function stateIsProcessing(state = "") {
  const s = cleanText(state).toLowerCase();

  return (
    s.includes("istruttor")
    || s.includes("lavoraz")
    || s.includes("caricat")
    || s.includes("banca")
  );
}


function buildAutomaticSuggestion({
  state,
  daysInactive,
  missingDocs = [],
  isStale = false,
  isIncomplete = false,
}) {
  const actions = [];

  if (stateIsToProcess(state)) {
    actions.push(
      "Avviare l'istruttoria: verificare anagrafica, finalità, importo richiesto e documentazione minima necessaria."
    );
  }

  if (isIncomplete) {
    if (missingDocs.length) {
      actions.push(
        `Richiedere o verificare i documenti mancanti: ${missingDocs.slice(0, 6).join(", ")}${missingDocs.length > 6 ? "…" : ""}.`
      );
    } else {
      actions.push(
        "Verificare la checklist documentale e richiedere le integrazioni ancora necessarie."
      );
    }
  }

  if (isStale) {
    actions.push(
      `La pratica non registra attività utile da ${daysInactive} giorni: contattare cliente/banca e registrare il prossimo passo nella timeline.`
    );
  }

  if (stateIsProcessing(state) && !isIncomplete) {
    actions.push(
      "Verificare se ci sono richieste pendenti della banca, esiti da sollecitare o passaggi successivi da pianificare."
    );
  }

  if (!actions.length) {
    actions.push(
      "Controllare lo stato corrente, l'ultima attività e definire il prossimo passaggio operativo."
    );
  }

  return actions.join(" ");
}


async function userCanAccessPractice(uid, profile, practice = {}) {
  const role =
    cleanText(profile?.ruolo).toLowerCase();

  if (role === "admin") return true;

  const ownerUid =
    cleanText(practice.consulente_uid)
    || cleanText(practice.workspace_uid)
    || cleanText(practice.owner_uid);

  if (!ownerUid) return false;
  if (ownerUid === uid) return true;

  const directVisible =
    Array.isArray(profile?.collaboratori_visibili)
      ? profile.collaboratori_visibili.map(x => cleanText(x)).filter(Boolean)
      : [];

  if (role === "responsabile") {
    if (directVisible.includes(ownerUid)) return true;

    const ownerSnap =
      await db.collection("consulenti").doc(ownerUid).get();

    return (
      ownerSnap.exists
      && cleanText(ownerSnap.data()?.responsabile_uid) === uid
    );
  }

  if (role === "segreteria") {
    if (directVisible.includes(ownerUid)) return true;

    const ownerSnap =
      await db.collection("consulenti").doc(ownerUid).get();

    if (!ownerSnap.exists) return false;

    const managerUid =
      cleanText(ownerSnap.data()?.responsabile_uid);

    return !!managerUid && directVisible.includes(managerUid);
  }

  return false;
}


const dashboardGestionaleDati =
  onCall(
    {
      region:
        "us-central1",
    },

    async request => {

      const uid =
        request.auth?.uid;

      if (!uid) {
        throw new HttpsError(
          "unauthenticated",
          "Accesso richiesto."
        );
      }

      /*
       * Recupera il profilo dell'utente autenticato.
       * Il report viene calcolato SOLO sul perimetro di pratiche
       * che il ruolo può effettivamente vedere.
       */
      const profileSnap =
        await db
          .collection("consulenti")
          .doc(uid)
          .get();

      if (!profileSnap.exists) {
        throw new HttpsError(
          "permission-denied",
          "Profilo consulente non trovato."
        );
      }

      const profile =
        profileSnap.data() || {};

      if (profile.attivo === false) {
        throw new HttpsError(
          "permission-denied",
          "Profilo consulente non attivo."
        );
      }

      const role =
        cleanText(
          profile.ruolo
        )
          .toLowerCase();

      const directVisible =
        Array.isArray(
          profile.collaboratori_visibili
        )
          ? profile.collaboratori_visibili
              .map(x => cleanText(x))
              .filter(Boolean)
          : [];

      /*
       * Carichiamo le pratiche e applichiamo il perimetro lato backend.
       * In questo modo NON basta modificare l'HTML per vedere dati
       * appartenenti ad altri consulenti.
       */
      const snap =
        await db
          .collection(
            "pratiche_mutuo"
          )
          .limit(
            5000
          )
          .get();

      const allPractices =
        snap.docs
          .map(
            doc => ({
              id:
                doc.id,

              ...(
                doc.data()
                ||
                {}
              ),
            })
          );

      let practices = [];
      let leadOwnerUids = new Set([uid, ...directVisible]);

      if (role === "admin") {
        practices =
          allPractices;
      }

      else if (role === "consulente") {
        /*
         * CONSULENTE:
         * esclusivamente pratiche assegnate tramite consulente_uid.
         *
         * Per vecchie pratiche che non hanno ancora consulente_uid,
         * usiamo workspace_uid/owner_uid solo come fallback legacy.
         *
         * collega_segnalato_uid NON attribuisce visibilità.
         */
        practices =
          allPractices.filter(
            practice => {
              const consultantUid =
                cleanText(
                  practice.consulente_uid
                );

              const legacyOwnerUid =
                !consultantUid
                  ? cleanText(
                      practice.workspace_uid
                      ||
                      practice.owner_uid
                    )
                  : "";

              return (
                consultantUid
                ||
                legacyOwnerUid
              ) === uid;
            }
          );
      }

      else if (role === "responsabile") {
        /*
         * RESPONSABILE:
         * proprie pratiche + pratiche dei consulenti assegnati.
         *
         * Oltre a collaboratori_visibili leggiamo anche responsabile_uid
         * dai profili, così la nuova gerarchia resta la fonte autorevole.
         */
        const managedSnap =
          await db
            .collection("consulenti")
            .where(
              "responsabile_uid",
              "==",
              uid
            )
            .get();

        const managedUids =
          new Set(
            [
              uid,
              ...directVisible,
              ...managedSnap.docs.map(
                doc => doc.id
              ),
            ]
              .map(x => cleanText(x))
              .filter(Boolean)
          );
        leadOwnerUids = managedUids;

        practices =
          allPractices.filter(
            practice => {
              const consultantUid =
                cleanText(
                  practice.consulente_uid
                );

              const ownerUid =
                consultantUid
                ||
                cleanText(
                  practice.workspace_uid
                  ||
                  practice.owner_uid
                );

              return (
                !!ownerUid &&
                managedUids.has(ownerUid)
              );
            }
          );
      }

      else if (role === "segreteria") {
        /*
         * SEGRETERIA / BACKOFFICE:
         * - utenti assegnati direttamente;
         * - Responsabili assegnati;
         * - tutti i consulenti dei Responsabili assegnati.
         */
        const visibleUids =
          new Set(
            [
              uid,
              ...directVisible,
            ]
              .map(x => cleanText(x))
              .filter(Boolean)
          );

        const assignedManagers =
          new Set();

        for (const visibleUid of directVisible) {
          const visibleProfileSnap =
            await db
              .collection("consulenti")
              .doc(visibleUid)
              .get();

          if (!visibleProfileSnap.exists) {
            continue;
          }

          const visibleProfile =
            visibleProfileSnap.data() || {};

          if (
            cleanText(
              visibleProfile.ruolo
            ).toLowerCase() ===
            "responsabile"
          ) {
            assignedManagers.add(
              visibleUid
            );
          }
        }

        for (const managerUid of assignedManagers) {
          const teamSnap =
            await db
              .collection("consulenti")
              .where(
                "responsabile_uid",
                "==",
                managerUid
              )
              .get();

          teamSnap.docs.forEach(
            doc =>
              visibleUids.add(
                doc.id
              )
          );
        }
        leadOwnerUids = visibleUids;

        practices =
          allPractices.filter(
            practice => {
              const consultantUid =
                cleanText(
                  practice.consulente_uid
                );

              const ownerUid =
                consultantUid
                ||
                cleanText(
                  practice.workspace_uid
                  ||
                  practice.owner_uid
                );

              return (
                !!ownerUid &&
                visibleUids.has(ownerUid)
              );
            }
          );
      }

      else {
        throw new HttpsError(
          "permission-denied",
          "Ruolo non autorizzato alla dashboard gestionale."
        );
      }

      const accessiblePractices = role === 'consulente' ? allPractices.filter(p=>leadOwnerUids.has(cleanText(p.consulente_uid||p.workspace_uid||p.owner_uid||p.assegnato_a_uid))) : practices.slice();
      const periodStart = String(request.data?.periodStart || '');
      const periodEnd = String(request.data?.periodEnd || '');
      let periodExcludedUndated = 0;

      const now =
        Date.now();

      const crmOwnerUids = new Set(role === 'consulente' ? [] : directVisible);
      if (role === 'segreteria') crmOwnerUids.delete(uid);
      else crmOwnerUids.add(uid);

      const [leadSnap, crmSnapshots] = await Promise.all([
        db.collection('acquisizione_lead').get(),
        role === 'admin'
          ? Promise.all([db.collection('crm_leads_2026').get()])
          : Promise.all([...crmOwnerUids].map(ownerUid =>
              db.collection('crm_leads_2026').where('owner_uid', '==', ownerUid).get()
            )),
      ]);
      const reconciliation = require('./lead-reconciliation');
      const {day: periodDay, consultationDay} = require('./dashboard-period');
      const {displaySource} = require('./lead-display');
      const {contractLead, currentPracticeState, practiceProgress, practiceAttribution, sourceCategory, progressBySource} = require('./practice-progress');
      const romeDay = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Europe/Rome'});
      const crmLeads = crmSnapshots.flatMap(snapshot => snapshot.docs.map(doc => {
        const lead = doc.data();
        const createdAt = lead.createdAt?.toDate?.();
        const createdDay = periodDay(lead.createdKey) || periodDay(lead.created)
          || (createdAt ? romeDay.format(createdAt) : '');
        return {
          leadId: /^\d+$/.test(doc.id) ? doc.id : null,
          consultantUid: cleanText(lead.owner_uid),
          name: lead.name,
          email: lead.email,
          phone: lead.phone,
          crmId: doc.id,
          practiceLink: lead.practiceLink,
          practiceReview: lead.practiceReview,
          contract: contractLead(lead),
          product: lead.product,
          convention: lead.convention,
          source: lead.source === '—' ? '' : lead.source,
          subchannel: lead.subchannel === '—' ? '' : lead.subchannel,
          partner: lead.agency === '—' ? '' : lead.agency,
          received: createdDay ? new Date(createdDay + 'T12:00:00Z') : null,
        };
      }));
      const crmLeadIds = new Set(crmLeads.map(lead => lead.leadId).filter(Boolean));
      const mailLeads = leadSnap.docs.map(doc => doc.data()).filter(lead =>
        (role === 'admin' || leadOwnerUids.has(cleanText(lead.consultantUid)))
        && !crmLeadIds.has(cleanText(lead.leadId))
      );
      const accessibleLeads = [...crmLeads, ...mailLeads];
      const involvedOwners=[...new Set([...accessibleLeads.map(l=>cleanText(l.consultantUid)),...accessiblePractices.map(reconciliation.owner)].filter(Boolean))];
      const involvedProfiles=await Promise.all(involvedOwners.map(id=>db.collection('consulenti').doc(id).get()));
      const profileByUid=Object.fromEntries(involvedProfiles.map((snap,i)=>[involvedOwners[i],snap.data()||{}]));
      const matched = reconciliation.reconcile(accessibleLeads,accessiblePractices,profileByUid);
      const contractOnly = [];
      const handledContracts = new Set();
      const practicesByLead = new Map();
      for (const practice of accessiblePractices) {
        if (!practice.crm_lead_id) continue;
        const claims = practicesByLead.get(practice.crm_lead_id) || [];
        claims.push(practice);
        practicesByLead.set(practice.crm_lead_id, claims);
      }
      accessibleLeads.forEach((lead, index) => {
        if (!lead.contract || !lead.crmId || handledContracts.has(lead.crmId)) return;
        handledContracts.add(lead.crmId);
        const claims = practicesByLead.get(lead.crmId) || [];
        const match = matched.linked.get(index);
        if (claims.length > 1 || (claims.length && match && claims[0].id !== match.id)) return;
        const practice = claims[0] || match;
        if (practice) {
          if (currentPracticeState(practice) !== 'stipulato' || lead.contract.stateDay >= practiceProgress(practice).stateDate) {
            practice.stato_pratica = 'stipulato';
            practice.crmContract = lead.contract;
          }
          return;
        }
        // A claimed or ambiguous fascicolo must not become a second practice.
        if (lead.practiceLink?.id || matched.ambiguousLeadIndices.has(index)
          || accessiblePractices.some(item => item.crm_lead_id === lead.crmId
            || reconciliation.identityMatches(lead, item).length)) return;
        contractOnly.push({
          id: 'crm-contract-' + lead.crmId,
          crmContractOnly: true,
          crm_lead_id: lead.crmId,
          crmContract: lead.contract,
          cliente_nome_completo: lead.name,
          consulente_uid: lead.consultantUid,
          stato_pratica: 'stipulato',
          finalita: lead.product,
        });
      });
      const leadPeriodPractices = periodStart
        ? require('./dashboard-period').filter(accessiblePractices,periodStart,periodEnd).practices : accessiblePractices;
      const mortgageContracts = require('./mortgage-contracts');
      const mortgageSnapshot = (await db.collection(mortgageContracts.collection).doc(mortgageContracts.snapshotId).get()).data();
      let mortgageCoverage = null;
      let mortgageOnly = [];
      if (mortgageSnapshot?.rows?.length) {
        const rows = mortgageSnapshot.rows.filter(row => role === 'admin' || leadOwnerUids.has(row.uid));
        const owners = new Set(rows.map(row => row.uid));
        const entries = mortgageContracts.reconcile({...mortgageSnapshot,rows}, accessiblePractices);
        const exact = new Map(entries.filter(item => item.practice).map(item => [item.practice.id,item.row]));
        const covered = (practice, stateDay) => mortgageContracts.inCoverage(mortgageSnapshot,owners,practice,stateDay);
        practices = practices.filter(practice => {
          const row = exact.get(practice.id);
          if (row) {
            practice.stato_pratica = 'stipulato';
            practice.crmContract = {stateDay:row.date};
            practice.exportMortgageId = row.id;
            return true;
          }
          return currentPracticeState(practice) !== 'stipulato' || !covered(practice,practiceProgress(practice).stateDate);
        });
        // Confirmed correspondence between the CRM lead and the Mutui export.
        const sessaMortgage = rows.find(row => row.id === '337224');
        for (let index = contractOnly.length - 1; index >= 0; index--) {
          const item = contractOnly[index];
          const isSessaDuplicate = item.crm_lead_id === '963817'
            && sessaMortgage?.uid === item.consulente_uid;
          if (isSessaDuplicate || covered(item,item.crmContract.stateDay)) contractOnly.splice(index,1);
        }
        mortgageOnly = entries.filter(item => !item.practice).map(({row,issue}) => ({
          id:'export-mutuo-' + row.id,
          exportMortgageId:row.id,
          mortgageReview:issue,
          crmContractOnly:true,
          crmContract:{stateDay:row.date},
          cliente_nome_completo:row.name,
          consulente_uid:row.uid,
          stato_pratica:'stipulato',
          banca:row.bank,
          tipo_fonte_pratica:row.source ? 'WEB' : '',
          provenienza:row.source ? {categoria:'web',canaleWeb:row.source} : undefined,
        }));
        mortgageCoverage = {start:mortgageSnapshot.start,end:mortgageSnapshot.end,
          total:rows.length,toReview:mortgageOnly.length};
      }
      if (periodStart || periodEnd) {
        try {
          const period = require('./dashboard-period');
          period.filter([], periodStart, periodEnd);
          practices = practices.filter(practice => {
            if (currentPracticeState(practice) !== 'stipulato') {
              const filtered = period.filter([practice], periodStart, periodEnd);
              periodExcludedUndated += filtered.excludedUndated;
              return filtered.practices.length > 0;
            }
            const day = practiceProgress(practice).stateDate;
            if (!day) periodExcludedUndated++;
            return day && day >= periodStart && day <= periodEnd;
          });
        } catch (_) {
          throw new HttpsError('invalid-argument', 'Seleziona un intervallo di date valido.');
        }
      }
      const visibleContractOnly = [...contractOnly,...mortgageOnly].filter(({crmContract:{stateDay}}) =>
        !periodStart || (stateDay && stateDay >= periodStart && stateDay <= periodEnd));
      practices = [...practices, ...visibleContractOnly];
      const confirmedLinks = new Map([...matched.linked].flatMap(([index, practice]) => {
        const lead = accessibleLeads[index];
        return reconciliation.confirmedPracticeId(lead) === practice.id ? [[practice.id, lead]] : [];
      }));
      const linkedSources = new Map([...confirmedLinks].map(([id, lead]) => [id, displaySource(lead)]));
      const leadCounts = {};
      const leadItems = [];
      let leadTotal = 0;
      for (let leadIndex=0;leadIndex<accessibleLeads.length;leadIndex++) {
        const lead = accessibleLeads[leadIndex];
        const received = lead.received || lead.receivedAt?.toDate?.();
        const day = received ? romeDay.format(received) : '';
        if (periodStart && (!day || day < periodStart || day > periodEnd)) continue;
        const source = displaySource(lead);
        leadCounts[source] = (leadCounts[source] || 0) + 1;
        const practice = matched.linked.get(leadIndex);
        leadItems.push({leadId:lead.crmId || lead.leadId || null,name:cleanText(lead.name,160) || 'Nome non disponibile', date:received?.toISOString() || null, source, originalSource:displaySource(lead,{raw:true}), sourceCategory:sourceCategory(source), consultantUid:cleanText(lead.consultantUid), practiceId:practice?.id||null, practiceConsultantUid:practice?reconciliation.owner(practice):null, practiceStarted:reconciliation.practiceStarted(practice), progress:practice ? practiceProgress(practice) : null, confirmedLink:Boolean(practice && reconciliation.confirmedPracticeId(lead) === practice.id), matchStatus:practice?'collegata':matched.ambiguousLeadIndices.has(leadIndex)?'da_verificare':'non_collegata'});
        leadTotal++;
      }
      for(const practice of leadPeriodPractices){
        if(!reconciliation.explicitDirect(practice)||matched.linkedPracticeIds.has(practice.id)||matched.ambiguous.has(practice.id))continue;
        const day=periodDay(practice.data_consulenza)||periodDay(practice.createdAt)||periodDay(practice.creato_il)||periodDay(practice.data_creazione);
        const name=practiceDisplayName(practice);
        leadItems.push({name, date:day?`${day}T12:00:00.000Z`:null, source:'Diretto',consultantUid:reconciliation.owner(practice),practiceConsultantUid:reconciliation.owner(practice),practiceId:practice.id,practiceStarted:reconciliation.practiceStarted(practice),matchStatus:'diretta'});
        leadCounts.Diretto=(leadCounts.Diretto||0)+1;leadTotal++;
      }
      const leadAgencyCounts=reconciliation.agencyCounts(accessibleLeads,leadPeriodPractices,profileByUid);
      const leadOwnerNames = Object.fromEntries(involvedOwners.map(id=>{const p=profileByUid[id]||{}; return [id,cleanText(p.nome_completo || [p.nome,p.cognome].filter(Boolean).join(' ') || p.email) || 'Consulente'];}));
      leadItems.forEach(x=>{x.consultant=leadOwnerNames[x.consultantUid] || 'Non indicato';x.practiceConsultant=x.practiceConsultantUid?(leadOwnerNames[x.practiceConsultantUid]||'Non indicato'):null;});
      const leadConversions=reconciliation.conversions(leadItems);
      const consultations = leadItems.filter(item => ['collegata', 'diretta'].includes(item.matchStatus));
      const leadFunnel = {
        consultations: consultations.length,
        practices: consultations.filter(item => item.practiceStarted).length,
      };

      const sevenDays =
        7
        *
        24
        *
        60
        *
        60
        *
        1000;

      const countsByState =
        {};

      const countsBySource = {
        agenzia_immobiliare:
          0,

        passaparola:
          0,

        diretto:
          0,

        web:
          0,

        altro:
          0,

        non_definito:
          0,
      };

      const agencyMap =
        new Map();

      let staleOver7Days =
        0;

      let incompleteDocs =
        0;

      let deliberate =
        0;

      let stipulated =
        0;

      const consultantMap =
        new Map();

      const attentionPractices = [];
      let toProcess = 0;
      let processing = 0;


      for (
        const practice of
        practices
      ) {

        const state =
          getState(
            practice
          );

        countsByState[
          state
        ] =
          (
            countsByState[
              state
            ]
            ||
            0
          )
          +
          1;

        if (['deliberata', 'delibera_reddituale_ok'].includes(state)) deliberate++;
        if (state === 'stipulato') stipulated++;

        const updated =
          latestPracticeActivityMillis(
            practice
          );

        if (
          updated
          &&
          now
          -
          updated
          >
          sevenDays
        ) {
          staleOver7Days +=
            1;
        }

        const isIncomplete = !practice.crmContractOnly &&
          practiceDocsIncomplete(
            practice
          );

        if (isIncomplete) {
          incompleteDocs +=
            1;
        }

        if (stateIsToProcess(state)) {
          toProcess += 1;
        }

        if (stateIsProcessing(state)) {
          processing += 1;
        }

        const daysInactive =
          updated
            ? Math.max(
                0,
                Math.floor(
                  (now - updated)
                  /
                  (24 * 60 * 60 * 1000)
                )
              )
            : null;

        const isStale =
          !!updated
          &&
          now - updated > sevenDays;

        const missingDocs =
          missingPracticeDocuments(
            practice
          );

        const reasons = [];

        if (stateIsToProcess(state)) {
          reasons.push("Pratica da istruire");
        }

        if (isStale) {
          reasons.push(
            `Nessuna attività utile da ${daysInactive} giorni`
          );
        }

        if (isIncomplete) {
          reasons.push(
            missingDocs.length
              ? `${missingDocs.length} documenti richiesti risultano mancanti`
              : "Documentazione incompleta"
          );
        }

        if (reasons.length) {
          attentionPractices.push({
            id: practice.id,
            cliente: practiceDisplayName(practice),
            stato: state,
            consulente_uid:
              cleanText(practice.consulente_uid)
              || cleanText(practice.workspace_uid)
              || cleanText(practice.owner_uid),
            consulente_email:
              cleanText(practice.consulente_email),
            giorni_inattivita: daysInactive,
            ultima_attivita_ms: updated || null,
            ferma_oltre_7_giorni: isStale,
            documentazione_incompleta: isIncomplete,
            da_istruire: stateIsToProcess(state),
            documenti_mancanti: missingDocs,
            motivi: reasons,
            suggerimento_automatico:
              buildAutomaticSuggestion({
                state,
                daysInactive,
                missingDocs,
                isStale,
                isIncomplete,
              }),
          });
        }

        const source =
          normalizePracticeSource(
            practice
          );

        const category =
          SOURCE_CATEGORIES
            .includes(
              source.categoria
            )
              ? source.categoria
              : "non_definito";

        countsBySource[
          category
        ] +=
          1;


        if (
          category ===
          "agenzia_immobiliare"
        ) {

          const agencyName =
            source
              .agenziaNome
            ||
            "Agenzia non specificata";

          const key =
            source
              .agenziaId
            ||
            agencyName
              .toLowerCase();

          const current =
            agencyMap.get(
              key
            )
            ||
            {
              id:
                key,

              nome:
                agencyName,

              pratiche:
                0,

              delibere:
                0,

              stipule:
                0,

              referenti:
                new Set(),

              tempi:
                [],
            };

          current.pratiche +=
            1;

          if (['deliberata', 'delibera_reddituale_ok'].includes(state)) current.delibere++;
          if (state === 'stipulato') current.stipule++;

          if (
            source
              .referenteId
            ||
            source
              .referenteNome
          ) {
            current
              .referenti
              .add(
                source
                  .referenteId
                ||
                source
                  .referenteNome
              );
          }

          agencyMap.set(
            key,
            current
          );
        }

        const practiceConsultantUid =
          cleanText(
            practice.consulente_uid
            ||
            practice.workspace_uid
            ||
            practice.owner_uid
          );

        if (practiceConsultantUid) {
          const currentConsultant =
            consultantMap.get(
              practiceConsultantUid
            )
            ||
            {
              uid: practiceConsultantUid,
              nome:
                cleanText(practice.referente)
                || cleanText(practice.consulente_nome)
                || cleanText(practice.consulente_email)
                || practiceConsultantUid,
              email:
                cleanText(practice.consulente_email),
              pratiche: 0,
              delibere: 0,
              stipule: 0,
            };

          currentConsultant.pratiche += 1;

          if (['deliberata', 'delibera_reddituale_ok'].includes(state)) currentConsultant.delibere++;
          if (state === 'stipulato') currentConsultant.stipule++;

          consultantMap.set(
            practiceConsultantUid,
            currentConsultant
          );
        }

      }


      /*
       * Completiamo nome/email dai profili consulenti, quando disponibili.
       */
      const consultants = await Promise.all(Array.from(consultantMap.values(), async item => {
        let nome = item.nome;
        let email = item.email;

        try {
          const consultantSnap =
            await db
              .collection("consulenti")
              .doc(item.uid)
              .get();

          if (consultantSnap.exists) {
            const consultantProfile =
              consultantSnap.data() || {};

            nome =
              [
                cleanText(consultantProfile.nome),
                cleanText(consultantProfile.cognome),
              ]
                .filter(Boolean)
                .join(" ")
              ||
              cleanText(consultantProfile.nome_completo)
              ||
              nome;

            email =
              cleanText(consultantProfile.email)
              ||
              email;
          }
        } catch (error) {
          console.warn(
            "Profilo consulente non disponibile:",
            item.uid,
            error
          );
        }

        return {
          ...item,
          nome,
          email,
          conversione:
            item.pratiche
              ? (
                  item.stipule
                  /
                  item.pratiche
                  *
                  100
                )
              : 0,
        };
      }));

      consultants.sort(
        (a, b) =>
          b.pratiche - a.pratiche
          ||
          String(a.nome).localeCompare(
            String(b.nome),
            "it"
          )
      );


      const agencies =
        Array.from(
          agencyMap.values()
        )
        .map(
          agency => ({
            id:
              agency.id,

            nome:
              agency.nome,

            referentiAttivi:
              agency
                .referenti
                .size,

            pratiche:
              agency.pratiche,

            delibere:
              agency.delibere,

            stipule:
              agency.stipule,

            conversione:
              agency.pratiche
                ? (
                    agency.stipule
                    /
                    agency.pratiche
                    *
                    100
                  )
                : 0,
          })
        )
        .sort(
          (
            a,
            b
          ) =>
            b.pratiche
            -
            a.pratiche
        );


      const progressPermissions = require('./config/permissions').mergePermissions(role, profile.permessi);
      const linkedOriginalSources = new Map(leadItems.filter(lead => lead.confirmedLink)
        .map(lead => [lead.practiceId, lead.originalSource]));
      const linkedLeadDates = new Map(leadItems.filter(lead => lead.confirmedLink)
        .map(lead => [lead.practiceId, periodDay(lead.date)]));
      const progressRecords = practices.map(practice => {
        const attribution = practiceAttribution(practice, linkedSources);
        return {
          id: practice.crmContractOnly ? null : practice.id,
          crmContractOnly: Boolean(practice.crmContractOnly),
          mortgageId: practice.exportMortgageId || '',
          mortgageReview: practice.mortgageReview || '',
          name: practiceDisplayName(practice),
          ...attribution, sourceKey: reconciliation.norm(attribution.source),
          consultantUid: reconciliation.owner(practice),
          consultant: leadOwnerNames[reconciliation.owner(practice)] || 'Non indicato',
          purpose: cleanText(practice.finalita, 120),
          bank: cleanText(practice.banca_nome || practice.banca, 120),
          bankReference: cleanText(practice.numero_pratica_banca, 120),
          consultationDate: consultationDay(practice),
          createdDate: periodDay(practice.createdAt || practice.creato_il || practice.data_creazione),
          reminderDate: practice.stato_reminder_attivo ? periodDay(practice.stato_reminder_data) : '',
          linkedLeadDate: linkedLeadDates.get(practice.id) || '',
          linkedLeadId: cleanText(confirmedLinks.get(practice.id)?.crmId || practice.crm_lead_id, 300),
          amount: cleanText(practice.importo_richiesto, 80),
          updated: practice.crmContract?.stateDay || periodDay(practice.stato_pratica_aggiornato_il),
          verifiedLead: Boolean(practice.crmContractOnly || confirmedLinks.has(practice.id)),
          canUpdateFields: !practice.crmContractOnly && (role === 'admin' || Boolean(progressPermissions.cambia_stato)),
          originalSource: practiceAttribution(practice, new Map()).source === 'Provenienza da verificare'
            ? linkedOriginalSources.get(practice.id) || attribution.source
            : cleanText(practice.segnalatore_riferimento || practice.provenienza?.agenziaNome || practice.provenienza?.segnalatoDa || practice.provenienza?.canaleWeb || practice.provenienza?.altroDettaglio || attribution.source),
          canUpdate: !practice.crmContractOnly && (role === 'admin' || Boolean(progressPermissions.cambia_stato)),
          canLink: !practice.crmContractOnly && (role === 'admin' || ((role === 'segreteria' && progressPermissions.cambia_stato) || (Boolean(progressPermissions.modifica_scheda_consulenza) && reconciliation.owner(practice) === uid))),
          ...practiceProgress(practice),
        };
      });

      return {
        ok: true,
        practiceProgress: progressBySource(leadItems, practices, linkedSources),
        practiceProgressRecords: progressRecords,
        practiceProgressCoverage: {excludedUndated: periodExcludedUndated, mortgageCoverage},
        practiceStatusOptions: require('./practice-status-labels'),
        leadAcquisition:{total:leadTotal,funnel:leadFunnel, sources:leadCounts, conversions:leadConversions, agencyPracticeCounts:leadAgencyCounts, items:leadItems.sort((a,b)=>String(b.date||'').localeCompare(String(a.date||'')))},

        /*
         * Utile anche per verificare dal browser quale perimetro
         * è stato applicato senza esporre pratiche non autorizzate.
         */
        scope: {
          role,
          uid,
          practiceCount:
            practices.length,
        },

        period: periodStart ? {start:periodStart,end:periodEnd,excludedUndated:periodExcludedUndated} : null,
        totalPractices:
          practices.length,

        toProcess,

        processing,

        deliberate,

        stipulated,

        staleOver7Days,

        incompleteDocs,

        countsByState,

        countsBySource,

        agencies,

        consultants,

        attentionPractices,
        operationalMetrics: require('./dashboard-metrics').metrics(practices, practiceDisplayName),
      };

    }
  );


const dashboardPraticaSuggerimentoAI =
  onCall(
    {
      region: "us-central1",
      secrets: ["OPENAI_API_KEY"],
      timeoutSeconds: 60,
      memory: "256MiB",
    },

    async request => {
      const uid = request.auth?.uid;

      if (!uid) {
        throw new HttpsError(
          "unauthenticated",
          "Accesso richiesto."
        );
      }

      const practiceId =
        cleanText(request.data?.practiceId);

      if (!practiceId) {
        throw new HttpsError(
          "invalid-argument",
          "practiceId mancante."
        );
      }

      const [profileSnap, practiceSnap] =
        await Promise.all([
          db.collection("consulenti").doc(uid).get(),
          db.collection("pratiche_mutuo").doc(practiceId).get(),
        ]);

      if (!profileSnap.exists) {
        throw new HttpsError(
          "permission-denied",
          "Profilo utente non trovato."
        );
      }

      if (!practiceSnap.exists) {
        throw new HttpsError(
          "not-found",
          "Pratica non trovata."
        );
      }

      const profile = profileSnap.data() || {};
      const practice = {
        id: practiceSnap.id,
        ...(practiceSnap.data() || {}),
      };

      if (
        !(await userCanAccessPractice(
          uid,
          profile,
          practice
        ))
      ) {
        throw new HttpsError(
          "permission-denied",
          "Non puoi analizzare questa pratica."
        );
      }

      const state = getState(practice);
      const updated =
        latestPracticeActivityMillis(practice);
      const now = Date.now();
      const daysInactive =
        updated
          ? Math.max(
              0,
              Math.floor(
                (now - updated)
                /
                (24 * 60 * 60 * 1000)
              )
            )
          : null;

      const missingDocs =
        missingPracticeDocuments(practice);

      const context = {
        id: practice.id,
        cliente: practiceDisplayName(practice),
        stato: state,
        giorniInattivita: daysInactive,
        documentiMancanti: missingDocs,
        documentazioneIncompleta:
          practiceDocsIncomplete(practice),
        provenienza:
          normalizePracticeSource(practice),
        note:
          cleanText(
            practice.note_pratica
            || practice.note
            || practice.notePratica,
            1500
          ),
        ultimaAttivitaCliente:
          Array.isArray(practice.attivita_cliente_log)
            ? practice.attivita_cliente_log.slice(-5)
            : [],
        ultimeAttivitaInterne:
          Array.isArray(practice.attivita_interne)
            ? practice.attivita_interne.slice(-5)
            : [],
      };

      const apiKey =
        process.env.OPENAI_API_KEY;

      if (!apiKey) {
        throw new HttpsError(
          "failed-precondition",
          "OPENAI_API_KEY non configurata."
        );
      }

      const response =
        await fetch(
          "https://api.openai.com/v1/responses",
          {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              model: "gpt-5.6-luna",
              store: false,
              input: [
                {
                  role: "developer",
                  content:
                    "Sei un assistente operativo per pratiche di mutuo. Analizza esclusivamente i dati forniti. Non inventare documenti, esiti bancari o informazioni mancanti. Rispondi in italiano, in modo concreto e sintetico. Indica: 1) criticità rilevate; 2) prossime azioni consigliate in ordine pratico; 3) cosa verificare prima di contattare banca o cliente. Non dare garanzie di delibera o approvazione.",
                },
                {
                  role: "user",
                  content:
                    `Analizza questa pratica e suggerisci come portarla avanti:\\n${JSON.stringify(context, null, 2)}`,
                },
              ],
              max_output_tokens: 700,
            }),
          }
        );

      if (!response.ok) {
        const errorText =
          await response.text();

        console.error(
          "OpenAI dashboard suggestion:",
          response.status,
          errorText
        );

        throw new HttpsError(
          "internal",
          "Errore durante la generazione del suggerimento AI."
        );
      }

      const data =
        await response.json();

      const text =
        cleanText(
          data.output_text
          ||
          (Array.isArray(data.output)
            ? data.output
                .flatMap(item => item.content || [])
                .map(item => item.text || "")
                .filter(Boolean)
                .join("\\n")
            : ""),
          8000
        );

      return {
        ok: true,
        practiceId,
        generatedAt:
          new Date().toISOString(),
        text:
          text
          ||
          "Nessun suggerimento AI disponibile.",
      };
    }
  );


module.exports = {
  SOURCE_CATEGORIES,
  salvaProvenienzaPratica,
  listaAgenzieImmobiliari,
  dashboardGestionaleDati,
  dashboardPraticaSuggerimentoAI,
};
