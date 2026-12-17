declare module "@deepseek-ai/dsh-typert-protocol" {
  export type RemoteResult<T> =
    | { ok: true; value: T }
    | { ok: false; error: { code: string; message: string } };

  export interface InvocationDescriptor {
    id: string;
    service: string;
    namespace: string;
    method: string;
    invocation: { kind: string };
    parameters: readonly unknown[];
    result: unknown;
    sourceLocation?: { file: string; line: number; column: number };
  }

  export interface TypertRemoteContribution {
    package: string;
    descriptors: readonly InvocationDescriptor[];
  }

  export class TypertRemoteService {
    constructor(ctx: unknown, namespace: string);
  }
}

declare module "@deepseek-ai/cordis" {
  export interface Context {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
  }
}
