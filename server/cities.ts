/* Our own city list: customer locations never go to an outside lookup service. [name, region, lat, lng] */
export const CITIES: readonly (readonly [string, string, number, number])[] = [
  ['Toronto', 'ON', 43.6532, -79.3832], ['Vaughan', 'ON', 43.8361, -79.4983], ['Mississauga', 'ON', 43.5890, -79.6441], ['Brampton', 'ON', 43.7315, -79.7624],
  ['Markham', 'ON', 43.8561, -79.3370], ['Richmond Hill', 'ON', 43.8828, -79.4403], ['Maple', 'ON', 43.8563, -79.5085], ['Woodbridge', 'ON', 43.7833, -79.5980],
  ['Scarborough', 'ON', 43.7764, -79.2318], ['Etobicoke', 'ON', 43.6205, -79.5132], ['North York', 'ON', 43.7615, -79.4111], ['Thornhill', 'ON', 43.8161, -79.4245],
  ['Aurora', 'ON', 44.0065, -79.4504], ['Newmarket', 'ON', 44.0592, -79.4613], ['King City', 'ON', 43.9283, -79.5283], ['Bolton', 'ON', 43.8750, -79.7360],
  ['Caledon', 'ON', 43.8668, -79.8580], ['Oakville', 'ON', 43.4675, -79.6877], ['Burlington', 'ON', 43.3255, -79.7990], ['Milton', 'ON', 43.5183, -79.8774],
  ['Georgetown', 'ON', 43.6500, -79.9167], ['Hamilton', 'ON', 43.2557, -79.8711], ['Pickering', 'ON', 43.8384, -79.0868], ['Ajax', 'ON', 43.8509, -79.0204],
  ['Whitby', 'ON', 43.8975, -78.9429], ['Oshawa', 'ON', 43.8971, -78.8658], ['Barrie', 'ON', 44.3894, -79.6903], ['Innisfil', 'ON', 44.3001, -79.6110],
  ['Orangeville', 'ON', 43.9200, -80.0943], ['Guelph', 'ON', 43.5448, -80.2482], ['Kitchener', 'ON', 43.4516, -80.4925], ['Waterloo', 'ON', 43.4643, -80.5204],
  ['Cambridge', 'ON', 43.3616, -80.3144], ['Brantford', 'ON', 43.1394, -80.2644], ['London', 'ON', 42.9849, -81.2453], ['Windsor', 'ON', 42.3149, -83.0364],
  ['St. Catharines', 'ON', 43.1594, -79.2469], ['Niagara Falls', 'ON', 43.0896, -79.0849], ['Peterborough', 'ON', 44.3091, -78.3197], ['Kingston', 'ON', 44.2312, -76.4860],
  ['Ottawa', 'ON', 45.4215, -75.6972], ['Sudbury', 'ON', 46.4917, -80.9930], ['Thunder Bay', 'ON', 48.3809, -89.2477], ['Montreal', 'QC', 45.5017, -73.5673],
  ['Quebec City', 'QC', 46.8139, -71.2080], ['Halifax', 'NS', 44.6488, -63.5752], ['Winnipeg', 'MB', 49.8951, -97.1384], ['Regina', 'SK', 50.4452, -104.6189],
  ['Saskatoon', 'SK', 52.1332, -106.6700], ['Calgary', 'AB', 51.0447, -114.0719], ['Edmonton', 'AB', 53.5461, -113.4938], ['Vancouver', 'BC', 49.2827, -123.1207],
  ['Surrey', 'BC', 49.1913, -122.8490], ['Victoria', 'BC', 48.4284, -123.3656], ['Chicago', 'IL', 41.8781, -87.6298], ['Detroit', 'MI', 42.3314, -83.0458],
  ['Buffalo', 'NY', 42.8864, -78.8784], ['New York', 'NY', 40.7128, -74.0060], ['Miami', 'FL', 25.7617, -80.1918], ['Los Angeles', 'CA', 34.0522, -118.2437],
];
const byName = new Map(CITIES.map((c) => [c[0].toLowerCase(), c]));
export function findCity(name: string | null | undefined) {
  const c = name ? byName.get(name.trim().toLowerCase()) : undefined;
  return c ? { city: c[0], lat: c[2], lng: c[3] } : null;
}
