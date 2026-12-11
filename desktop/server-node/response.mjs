import edgeCookies from 'next/dist/compiled/@edge-runtime/cookies/index.js';

// Use the same cookie serialization as the web Route Handlers.
export class NextResponse extends Response {
  static json(value, init) {
    const response = Response.json(value, init);
    Object.setPrototypeOf(response, NextResponse.prototype);
    return response;
  }

  get cookies() {
    return new edgeCookies.ResponseCookies(this.headers);
  }
}
