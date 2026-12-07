const keyInput = document.getElementById("key");
const questionInput = document.getElementById("question");
const sendButton = document.getElementById("send");
const resultBox = document.getElementById("result");
const statusEl = document.getElementById("status");
const answerEl = document.getElementById("answer");
const citationsBox = document.getElementById("citations-box");
const citationsEl = document.getElementById("citations");

// The key lives in sessionStorage only: it is cleared when the tab closes.
keyInput.value = sessionStorage.getItem("apiKey") ?? "";
keyInput.addEventListener("input", () => sessionStorage.setItem("apiKey", keyInput.value));

function show(status, text, citations = []) {
  resultBox.hidden = false;
  statusEl.className = status;
  statusEl.textContent = { answered: "Answer", not_found: "Not found", error: "Error" }[status];
  answerEl.textContent = text;
  citationsEl.replaceChildren();
  for (const c of citations) {
    const li = document.createElement("li");
    li.textContent = c.label;
    citationsEl.append(li);
  }
  citationsBox.hidden = citations.length === 0;
}

document.getElementById("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const key = keyInput.value.trim();
  const question = questionInput.value.trim();
  if (!key || !question) {
    show("error", "Enter an API key and a question.");
    return;
  }
  sendButton.disabled = true;
  try {
    const response = await fetch("/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": key },
      body: JSON.stringify({ question }),
    });
    if (response.status === 401) {
      show("error", "The API key was not accepted.");
    } else if (!response.ok) {
      show("error", "The request failed. Please try again.");
    } else {
      const data = await response.json();
      show(data.status === "answered" ? "answered" : "not_found", data.answer, data.citations);
    }
  } catch {
    show("error", "Could not reach the server.");
  } finally {
    sendButton.disabled = false;
  }
});
