class TestNode {
  constructor(ownerDocument, nodeType, nodeName) {
    this.ownerDocument = ownerDocument;
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.parentNode = null;
    this.childNodes = [];
    this.listeners = new Map();
  }

  get firstChild() {
    return this.childNodes[0] ?? null;
  }

  get nextSibling() {
    if (!this.parentNode) return null;
    return this.parentNode.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null;
  }

  appendChild(child) {
    return this.insertBefore(child, null);
  }

  insertBefore(child, before) {
    if (child.parentNode) child.parentNode.removeChild(child);
    const index = before === null ? this.childNodes.length : this.childNodes.indexOf(before);
    this.childNodes.splice(index, 0, child);
    child.parentNode = this;
    return child;
  }

  removeChild(child) {
    const index = this.childNodes.indexOf(child);
    if (index >= 0) this.childNodes.splice(index, 1);
    if (this.ownerDocument.activeElement === child) this.ownerDocument.activeElement = null;
    child.parentNode = null;
    return child;
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener() {}

  dispatchEvent(event) {
    Object.defineProperty(event, "target", { configurable: true, value: this });
    let current = this;
    while (current) {
      Object.defineProperty(event, "currentTarget", { configurable: true, value: current });
      for (const listener of current.listeners.get(event.type) ?? []) listener.call(current, event);
      if (!event.bubbles) break;
      current = current.parentNode;
    }
    return !event.defaultPrevented;
  }
}

class TestText extends TestNode {
  constructor(ownerDocument, text) {
    super(ownerDocument, 3, "#text");
    this.nodeValue = text;
  }
}

class TestElement extends TestNode {
  constructor(ownerDocument, tagName) {
    super(ownerDocument, 1, tagName.toUpperCase());
    this.tagName = this.nodeName;
    this.namespaceURI = "http://www.w3.org/1999/xhtml";
    this.attributes = new Map();
    this.style = { setProperty() {}, removeProperty() {} };
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }

  click() {
    this.dispatchEvent(new Event("click", { bubbles: true, cancelable: true }));
  }

  set textContent(text) {
    this.childNodes = text ? [new TestText(this.ownerDocument, String(text))] : [];
    for (const child of this.childNodes) child.parentNode = this;
  }

  get textContent() {
    return this.childNodes.map((child) => child.nodeValue ?? child.textContent).join("");
  }
}

class TestDocument extends TestNode {
  constructor() {
    super(null, 9, "#document");
    this.ownerDocument = this;
    this.activeElement = null;
    this.documentElement = new TestElement(this, "html");
    this.body = new TestElement(this, "body");
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
  }

  createElement(tagName) {
    return new TestElement(this, tagName);
  }

  createElementNS(_namespace, tagName) {
    return new TestElement(this, tagName);
  }

  createTextNode(text) {
    return new TestText(this, text);
  }
}

export function installMiniDom() {
  const testDocument = new TestDocument();
  const testWindow = {
    document: testDocument,
    event: undefined,
    addEventListener() {},
    removeEventListener() {},
    getSelection() { return null; },
    HTMLIFrameElement: class {},
  };
  testDocument.defaultView = testWindow;

  const names = ["document", "window", "Node", "Element", "HTMLElement", "HTMLButtonElement", "IS_REACT_ACT_ENVIRONMENT"];
  const previous = new Map(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.assign(globalThis, {
    document: testDocument,
    window: testWindow,
    Node: TestNode,
    Element: TestElement,
    HTMLElement: TestElement,
    HTMLButtonElement: TestElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });

  const container = testDocument.createElement("div");
  testDocument.body.appendChild(container);
  return {
    container,
    document: testDocument,
    restore() {
      for (const [name, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    },
  };
}
