const local = ['localhost', '127.0.0.1'].includes(location.hostname);
export const ROOM_PAGE = local ? location.origin + '/' : 'https://tt.mattik.app/';
export const ROOM_API = new URL('api/', ROOM_PAGE).href;
