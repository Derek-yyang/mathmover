/** Small promise adapter around the native IndexedDB API. */

export function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('本地数据库请求失败'));
  });
}

export function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('本地数据库事务失败'));
    transaction.onabort = () => reject(transaction.error ?? new Error('本地数据库事务已中止'));
  });
}

export function openIndexedDatabase(
  name: string,
  version: number,
  upgrade: (database: IDBDatabase, event: IDBVersionChangeEvent) => void,
): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('当前环境不支持 IndexedDB，无法保存本地课件'));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    let blocked = false;
    request.onupgradeneeded = event => upgrade(request.result, event);
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) return database.close();
      database.onversionchange = () => database.close();
      resolve(database);
    };
    request.onerror = () => reject(request.error ?? new Error('无法打开本地课件数据库'));
    request.onblocked = () => {
      blocked = true;
      reject(new Error('本地课件数据库被其他页面占用，请关闭其他工作台后重试'));
    };
  });
}
