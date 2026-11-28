export interface LanServerOptions { port: number; autoStart: boolean; password?: string }
export interface LanServerStatus { running: boolean; port: number; autoStart: boolean; passwordRequired: boolean; urls: string[]; localUrl: string; error: string }
