export const COMPANY = {
  name: 'Meridian Services Pvt Ltd',
  gstin: '36AAAAA0000A1Z5',
  headOffice: 'Hyderabad',
  currency: 'INR'
};
export const REF='2026-12-22';
export const GST=COMPANY.gstin;

const EMPLOYEE_DATA = [
  ['Aarav Mehta','Sales','Consultant','Bengaluru','E029'],
  ['Sneha Reddy','Delivery','Consultant','Hyderabad','E029'],
  ['Rohit Kumar','Support','Consultant','Hyderabad','E029'],
  ['Divya Nair','Consulting','Consultant','Bengaluru','E029'],
  ['Vikram Singh','Sales','Consultant','Pune','E029'],
  ['Pooja Sharma','Delivery','Consultant','Hyderabad','E029'],
  ['Sandeep Rao','Support','Consultant','Bengaluru','E029'],
  ['Ayesha Siddiqui','Consulting','Consultant','Pune','E029'],
  ['Kiran Goud','Sales','Consultant','Hyderabad','E029'],
  ['Meera Iyer','Delivery','Consultant','Bengaluru','E029'],
  ['Nikhil Joshi','Support','Consultant','Pune','E029'],
  ['Lavanya P','Consulting','Consultant','Hyderabad','E029'],
  ['Arvind Menon','Sales','Consultant','Bengaluru','E029'],
  ['Swathi K','Delivery','Consultant','Pune','E029'],
  ['Imran Ali','Support','Consultant','Hyderabad','E030'],
  ['Deepa Pillai','Consulting','Consultant','Bengaluru','E030'],
  ['Manoj Yadav','Sales','Consultant','Pune','E030'],
  ['Harika V','Delivery','Consultant','Hyderabad','E030'],
  ['Suresh Babu','Support','Consultant','Bengaluru','E030'],
  ['Ritika Bose','Consulting','Consultant','Pune','E030'],
  ['Gaurav Saxena','Sales','Consultant','Hyderabad','E030'],
  ['Anusha M','Delivery','Consultant','Bengaluru','E030'],
  ['Prakash Hegde','Support','Consultant','Pune','E030'],
  ['Farhan Qureshi','Consulting','Consultant','Hyderabad','E030'],
  ['Bhavana S','Sales','Consultant','Bengaluru','E030'],
  ['Ajay Patil','Delivery','Consultant','Pune','E030'],
  ['Neelima Ch','Support','Consultant','Hyderabad','E030'],
  ['Rahul Verghese','Consulting','Finance Head','Bengaluru','E030'],
  ['Shalini Gupta','Sales','Manager','Pune','E028'],
  ['Venkatesh N','Delivery','Manager','Hyderabad','E028']
];

export const EMP = EMPLOYEE_DATA.map(([n,dept,designation,city,m],i)=>({
  id:`E${String(i+1).padStart(3,'0')}`,
  n,
  email:`emp${String(i+1).padStart(3,'0')}@example.com`,
  dept,
  designation,
  city,
  m
}));

export const TRIPS = {
  'TR-101':['Client workshop','Hyderabad','2026-12-07','2026-12-09','E001','Trip'],
  'TR-102':['Go-live support','Pune','2026-12-10','2026-12-11','E002','Trip'],
  'TR-103':['Site audit','Nagpur','2026-12-14','2026-12-15','E003','Trip'],
  'PR-201':['Retail analytics','Hyderabad','2026-10-01','2027-03-31','E004','Project'],
  'CL-301':['Kaveri Infrastructure','Chennai','2026-12-01','2026-12-31','E005','Client']
};

export const T1='Mumbai,Delhi NCR,Bengaluru,Hyderabad,Chennai,Kolkata'.split(',');
export const T2='Pune,Ahmedabad,Jaipur,Visakhapatnam,Kochi,Lucknow,Chandigarh'.split(',');
const CITY_ALIASES={'delhi':'delhi ncr','new delhi':'delhi ncr','gurugram':'delhi ncr','gurgaon':'delhi ncr','noida':'delhi ncr','bangalore':'bengaluru','vizag':'visakhapatnam'};

export function cityTier(value){
  const city=String(value||'').trim().toLowerCase().replace(/\s+/g,' ');
  const canonical=CITY_ALIASES[city]||city;
  return T1.some(name=>name.toLowerCase()==canonical)?1:T2.some(name=>name.toLowerCase()==canonical)?2:3;
}

export const CATS=['Hotel','Meal','Client meal','Local travel','Flight','Train','Laundry','Other'];
export const DEFAULTS={claims:[],rules:[],p:{submission_window:30,receipt_required_above:200,no_receipt_monthly_cap:1000,hotel_tier1:5500,hotel_tier2:4000,hotel_tier3:2500,meals_tier1:1000,meals_tier2:800,meals_tier3:600,client_meal_per_head:1500,local_travel:1500,flight_preapproval_above:10000,laundry_min_nights_exceeded:3,laundry:400,finance_head_above:25000}};
