import { GlobalRegistrator } from "@happy-dom/global-registrator";

// A real origin, so window.location.host is a valid SIWE domain in the tests.
GlobalRegistrator.register({ url: "http://localhost:3000" });
