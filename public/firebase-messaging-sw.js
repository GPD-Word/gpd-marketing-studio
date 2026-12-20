importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js");

fetch("/firebase-config.json")
  .then((response) => response.json())
  .then((config) => {
    firebase.initializeApp(config);
    firebase.messaging();
  });
