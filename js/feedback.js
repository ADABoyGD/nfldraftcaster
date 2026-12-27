/* DraftCaster feedback form. Posts to FormSubmit for gavin, with a mailto fallback. */
(function () {
  var TO = 'gavindawson22@gmail.com';
  var ENDPOINT = 'https://formsubmit.co/ajax/' + TO;
  var form = document.getElementById('feedbackForm');
  var statusEl = document.getElementById('feedbackStatus');
  var submitBtn = document.getElementById('feedbackSubmit');
  if (!form || !statusEl || !submitBtn) return;

  function setStatus(text, kind) {
    statusEl.textContent = text || '';
    statusEl.className = 'feedback-status' + (kind ? ' ' + kind : '');
  }

  function mailtoHref(fields) {
    var subject = 'DraftCaster feedback: ' + (fields.category || 'General');
    var lines = [
      'Category: ' + (fields.category || 'General'),
      'Name: ' + (fields.name || '(not given)'),
      'Email: ' + (fields.email || '(not given)'),
      '',
      fields.message || ''
    ];
    return 'mailto:' + TO + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(lines.join('\n'));
  }

  function readFields() {
    return {
      category: String(form.category.value || '').trim(),
      name: String(form.name.value || '').trim(),
      email: String(form.email.value || '').trim(),
      message: String(form.message.value || '').trim(),
      honey: String(form._honey && form._honey.value || '').trim()
    };
  }

  try {
    if (new URLSearchParams(location.search).get('sent') === '1') {
      setStatus('Thanks. Your feedback was sent to the DraftCaster inbox.', 'ok');
    }
  } catch (e) {}

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    var fields = readFields();
    if (fields.honey) {
      setStatus('Thanks. Your feedback was sent.', 'ok');
      form.reset();
      return;
    }
    if (!fields.category) {
      setStatus('Choose a feedback category.', 'err');
      form.category.focus();
      return;
    }
    if (fields.message.length < 8) {
      setStatus('Write a short message so we know what to look at.', 'err');
      form.message.focus();
      return;
    }
    if (fields.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) {
      setStatus('Enter a valid email, or leave email blank.', 'err');
      form.email.focus();
      return;
    }

    submitBtn.disabled = true;
    setStatus('Sending your feedback...');

    var payload = {
      category: fields.category,
      name: fields.name || 'Anonymous',
      email: fields.email || '',
      message: fields.message,
      _subject: 'DraftCaster feedback: ' + fields.category,
      _template: 'table',
      _captcha: 'false',
      _honey: ''
    };
    if (fields.email) payload._replyto = fields.email;

    fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (res) {
      return res.json().then(function (data) { return { res: res, data: data || {} }; }).catch(function () {
        return { res: res, data: {} };
      });
    }).then(function (out) {
      var ok = String(out.data.success) === 'true';
      var msg = String(out.data.message || '');
      if (ok) {
        setStatus('Thanks. Your feedback was sent to the DraftCaster inbox.', 'ok');
        form.reset();
        return;
      }
      if (/activat/i.test(msg)) {
        setStatus('The form is waiting on a one-time inbox confirmation. Use the email link below if you want to send this note now.', 'err');
        return;
      }
      setStatus((msg || 'The form could not send just now.') + ' Use the email link below as a fallback.', 'err');
    }).catch(function () {
      setStatus('The form could not send just now. Use the email link below as a fallback.', 'err');
    }).then(function () {
      submitBtn.disabled = false;
      var fallback = document.getElementById('feedbackMailto');
      if (fallback) fallback.href = mailtoHref(fields);
    });
  });
})();
