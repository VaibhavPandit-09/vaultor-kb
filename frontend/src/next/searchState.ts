export type Criteria={query:string;kind?:string;content:boolean;order:'created'|'updated'|'title'|'match';view?:string;tag?:string|null;tagName?:string;tags?:string[];anyTag?:boolean};
export const defaultCriteria:Criteria={query:'',content:false,order:'created'};
export const isFiltered=(c:Criteria)=>!!c.kind&&c.kind!=='all'||!!c.query.trim()||c.order!=='created'||!!c.view&&c.view!=='library'||!!c.tag||!!c.tags?.length;
/** Search controls are independent of the destination used to retrieve results. */
export const searchControlsChanged=(c:Criteria)=>!!c.query.length||c.content||c.order!=='created'||!!c.kind&&c.kind!=='all'||!!c.tag||!!c.tags?.length;
export const clearSearchControls=(c:Criteria):Criteria=>({...defaultCriteria,view:c.view});
